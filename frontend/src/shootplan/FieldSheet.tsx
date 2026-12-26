import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  Pause,
  Play,
  Printer,
  RotateCcw,
  Timer,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
import type { Shot, ShotStatus } from '../shootdemo/data.ts'
import { atMarker } from '../shootdemo/data.ts'
import { checkItems, referenceOf } from '../shootdemo/board.ts'
import { spoken } from '../shootdemo/checklist.ts'
import { Picture } from '../shootdemo/Elements.tsx'
import { LightPlan } from '../shootdemo/LightPlan.tsx'
import { ShotImage } from '../shootdemo/Sequence.tsx'
import type { WorkspaceProps } from './App.tsx'
import { sourceKey } from './sources.ts'
import {
  costBetween,
  durationOf,
  formatMinutes,
  moveItem,
  orderedShots,
  priorityOf,
  startTimeAt,
  statusOf,
  statusPatch,
  summaryOf,
} from './plan.ts'
import { Button, Chip, Segmented, StatusPill, cx, priorityLabel, statusLabel } from './ui/components.tsx'

type Props = WorkspaceProps & { shotId: string; performer: boolean }

const num = (i: number) => String(i + 1).padStart(2, '0')
const pad = (n: number) => String(n).padStart(2, '0')

function factsOf(shot: Shot, sources: Props['sources']) {
  return shot.facts ?? atMarker(sources[sourceKey(shot)], shot.marker)?.facts
}

function distanceOf(shot: Shot, sources: Props['sources']) {
  const f = factsOf(shot, sources)
  if (!f || !f.people.length) return 0
  return Math.min(
    ...f.people.map((p) =>
      Math.hypot(f.camera[0] - p.at[0], f.camera[1] - p.at[1], f.camera[2] - p.at[2]),
    ),
  )
}

function useElapsed(shotId: string) {
  const [running, setRunning] = useState(false)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    setRunning(false)
    setSeconds(0)
  }, [shotId])
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(id)
  }, [running])
  return { running, seconds, toggle: () => setRunning((r) => !r), reset: () => setSeconds(0) }
}

export function FieldSheet(props: Props) {
  const { plan, board, sources, shotId, performer, go, update, change, flush, doc } = props
  const field = useMemo(() => orderedShots(plan, 'field'), [plan])
  const summary = useMemo(() => summaryOf(plan, sources, board), [plan, sources, board])
  const [focusId, setFocusId] = useState(shotId)
  useEffect(() => {
    if (shotId && field.some((s) => s.id === shotId)) setFocusId(shotId)
  }, [shotId, field])
  const index = Math.max(
    0,
    field.findIndex((s) => s.id === focusId) >= 0
      ? field.findIndex((s) => s.id === focusId)
      : field.findIndex((s) => statusOf(s) !== 'done'),
  )
  const shot = field[index]
  const timer = useElapsed(shot?.id ?? '')
  const [dragId, setDragId] = useState('')
  const [overId, setOverId] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const printRef = useRef<HTMLDivElement>(null)

  function select(id: string) {
    setFocusId(id)
    go('field', { shot: id, view: performer ? 'performer' : undefined })
  }
  async function toggleStatus(s: Shot, status: ShotStatus) {
    setBusy(true)
    try {
      change(s, statusPatch(status))
      await flush()
    } finally {
      setBusy(false)
    }
  }
  async function print() {
    if (await flush()) window.print()
  }
  function reorder(fromId: string, toId: string) {
    if (!fromId || !toId || fromId === toId) return
    const ids = field.map((s) => s.id)
    const from = ids.indexOf(fromId),
      to = ids.indexOf(toId)
    if (from < 0 || to < 0) return
    const next = moveItem(ids, from, to)
    update({ order: next, orders: { story: plan.orders?.story, delivery: plan.orders?.delivery, field: next } })
  }
  function onDrop(e: DragEvent) {
    e.preventDefault()
    reorder(dragId, overId)
    setDragId('')
    setOverId('')
  }

  const done = field.filter((s) => statusOf(s) === 'done').length
  const remainingMust = field.filter((s) => priorityOf(s) === 'must' && statusOf(s) !== 'done')
  const next = field[index + 1]
  const costs = next ? costBetween(shot, next, board) : []
  const startAt = startTimeAt(
    board,
    field.slice(0, index).reduce((sum, s) => sum + durationOf(s), 0),
  )
  const checked = board.checked ?? []

  return (
    <div className={cx('sp-field', performer && 'sp-field--performer')}>
      <header className="sp-field__head">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={15} />} onClick={() => go('desk')}>
          策划台
        </Button>
        <strong className="sp-field__title" title={doc.title}>
          {props.canvas.project_name || doc.title}
        </strong>
        {!performer && (
          <>
            <span className="sp-field__progress" role="status">
              已拍 {done} / {field.length} · 必拍 {summary.mustDone}/{summary.mustTotal}
            </span>
            <span className="sp-top__spacer" />
            <Button size="sm" variant="ghost" icon={<UserRound size={15} />} onClick={() => go('field', { shot: shot?.id, view: 'performer' })}>
              给出镜者看
            </Button>
            <Button size="sm" variant="ghost" icon={<Printer size={15} />} onClick={() => void print()}>
              打印 / PDF
            </Button>
          </>
        )}
        {performer && (
          <>
            <span className="sp-top__spacer" />
            <Button size="sm" variant="ghost" icon={<ArrowLeft size={15} />} onClick={() => go('field', { shot: shot?.id })}>
              回到摄影师视图
            </Button>
          </>
        )}
      </header>

      {!shot ? (
        <div className="sp-field__empty">
          <strong>还没有镜头</strong>
          <p>回策划台写一句话或拖入参考图，现场单会自动生成。</p>
          <Button variant="primary" onClick={() => go('desk')}>
            回策划台
          </Button>
        </div>
      ) : performer ? (
        <PerformerView
          shot={shot}
          index={index}
          total={field.length}
          board={board}
          sources={sources}
          feedback={feedback}
          setFeedback={setFeedback}
          onPrev={() => select(field[Math.max(0, index - 1)].id)}
          onNext={() => select(field[Math.min(field.length - 1, index + 1)].id)}
          onUnable={async () => {
            setBusy(true)
            try {
              change(shot, { performer: feedback.trim() || '做不到' })
              setFeedback('')
              await flush()
            } finally {
              setBusy(false)
            }
          }}
          onClear={async () => {
            change(shot, { performer: '' })
            await flush()
          }}
          busy={busy}
        />
      ) : (
        <>
          {!checked.length && board.refs.length >= 0 && plan.prep && (
            <div className="sp-field__prep" aria-label="拍摄前准备">
              <strong>拍摄前</strong>
              {checkItems(plan.prep).map((item) => (
                <button
                  key={item}
                  type="button"
                  className={cx('sp-prep', checked.includes(item) && 'is-checked')}
                  aria-pressed={checked.includes(item)}
                  onClick={() =>
                    update({
                      board: {
                        ...board,
                        checked: checked.includes(item) ? checked.filter((x) => x !== item) : [...checked, item],
                      },
                    })
                  }
                >
                  {checked.includes(item) && <Check size={13} />}
                  {item}
                </button>
              ))}
            </div>
          )}
          {checked.length > 0 && plan.prep && (
            <details className="sp-field__prep sp-field__prep--more">
              <summary>拍摄前准备 · 已勾 {checked.length} 项</summary>
              {checkItems(plan.prep).map((item) => (
                <button
                  key={item}
                  type="button"
                  className={cx('sp-prep', checked.includes(item) && 'is-checked')}
                  aria-pressed={checked.includes(item)}
                  onClick={() =>
                    update({
                      board: {
                        ...board,
                        checked: checked.includes(item) ? checked.filter((x) => x !== item) : [...checked, item],
                      },
                    })
                  }
                >
                  {checked.includes(item) && <Check size={13} />}
                  {item}
                </button>
              ))}
            </details>
          )}

          <nav className="sp-timeline" aria-label="现场时间线" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
            {field.map((s, i) => {
              const start = startTimeAt(board, field.slice(0, i).reduce((sum, x) => sum + durationOf(x), 0))
              const st = statusOf(s)
              return (
                <div
                  key={s.id}
                  className={cx(
                    'sp-timeline__item',
                    s.id === shot.id && 'is-active',
                    st === 'done' && 'is-done',
                    overId === s.id && dragId !== s.id && 'is-over',
                  )}
                  draggable
                  onDragStart={() => setDragId(s.id)}
                  onDragEnd={() => {
                    setDragId('')
                    setOverId('')
                  }}
                  onDragOver={() => setOverId(s.id)}
                >
                  <button type="button" onClick={() => select(s.id)} aria-pressed={s.id === shot.id}>
                    <span className="sp-timeline__num">{num(i)}</span>
                    <span className="sp-timeline__name">{s.name}</span>
                    <span className="sp-timeline__meta">
                      {start && <span>{start}</span>}
                      <span>{durationOf(s)} 分</span>
                      <span className={cx('sp-dot', st === 'done' && 'is-done', st === 'redo' && 'is-redo')} aria-label={statusLabel[st]} />
                    </span>
                  </button>
                </div>
              )
            })}
          </nav>

          <main className="sp-field__card">
            <div className="sp-field__pic" style={{ aspectRatio: factsOf(shot, sources)?.aspect?.replace(':', ' / ') ?? '3 / 2' }}>
              <ShotImage shot={shot} board={board} sources={sources} />
            </div>
            <div className="sp-field__body">
              <div className="sp-field__meta">
                <span className="sp-field__num">{num(index)}</span>
                <strong>{shot.name}</strong>
                <Chip tone={priorityOf(shot) === 'must' ? 'warn' : 'neutral'}>{priorityLabel[priorityOf(shot)]}</Chip>
                <StatusPill status={statusOf(shot)} />
                <span className="sp-top__spacer" />
                {startAt && (
                  <Chip>
                    <Clock3 size={12} /> {startAt}
                  </Chip>
                )}
                <Chip>{durationOf(shot)} 分钟</Chip>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={timer.running ? <Pause size={14} /> : <Play size={14} />}
                  onClick={timer.toggle}
                >
                  {timer.running ? '暂停计时' : '计时'}
                </Button>
                <span className="sp-timer" role="timer" aria-label="本镜已用时间">
                  <Timer size={13} /> {pad(Math.floor(timer.seconds / 60))}:{pad(timer.seconds % 60)}
                </span>
                {timer.seconds > 0 && !timer.running && (
                  <Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} onClick={timer.reset}>
                    归零
                  </Button>
                )}
              </div>

              <h2 className="sp-field__cue">{spoken(shot.cue)}</h2>

              {shot.performer?.trim() && (
                <div className="sp-field__unable" role="alert">
                  <TriangleAlert size={15} />
                  出镜者反馈：{shot.performer.trim()}
                </div>
              )}

              {factsOf(shot, sources)?.lamps.length ? (
                <div className="sp-field__light">
                  <LightPlan facts={factsOf(shot, sources)!} compact />
                </div>
              ) : null}

              <dl className="sp-field__facts">
                <div>
                  <dt>机位与焦段</dt>
                  <dd>
                    {factsOf(shot, sources)
                      ? `${factsOf(shot, sources)!.mm} mm · ${factsOf(shot, sources)!.aspect} · 退距 ${distanceOf(shot, sources).toFixed(1)} m`
                      : shot.framing || '待预演'}
                  </dd>
                </div>
                <div>
                  <dt>用光</dt>
                  <dd>{shot.light || '自然光 / 待定'}</dd>
                </div>
                <div>
                  <dt>地点</dt>
                  <dd>
                    <MapPin size={12} /> {shot.place ?? board.location ?? '未定'}
                  </dd>
                </div>
                <div>
                  <dt>道具与补拍</dt>
                  <dd>
                    {[shot.practical, shot.need].filter(Boolean).join(' · ') || '无'}
                  </dd>
                </div>
              </dl>

              {shot.cue.trim() && (
                <p className="sp-field__framing">{shot.framing}</p>
              )}

              <div className="sp-field__actions">
                <Segmented
                  label="现场状态"
                  value={statusOf(shot)}
                  options={(['todo', 'done', 'redo'] as const).map((value) => ({ value, label: statusLabel[value] }))}
                  onChange={(value: ShotStatus) => void toggleStatus(shot, value)}
                />
                <span className="sp-top__spacer" />
                <Button
                  variant="ghost"
                  icon={<ChevronLeft size={16} />}
                  disabled={index === 0}
                  onClick={() => select(field[index - 1].id)}
                >
                  上一镜
                </Button>
                <Button
                  variant={statusOf(shot) === 'done' ? 'ghost' : 'primary'}
                  icon={<ChevronRight size={16} />}
                  disabled={index >= field.length - 1}
                  onClick={() => {
                    void toggleStatus(shot, 'done').then(() => select(field[Math.min(field.length - 1, index + 1)].id))
                  }}
                >
                  {statusOf(shot) === 'done' ? '下一镜' : '已拍，下一镜'}
                </Button>
              </div>

              <div className="sp-field__next">
                {next ? (
                  <>
                    <span className="sp-hint">下一镜</span>
                    <strong>
                      {num(index + 1)} {next.name}
                    </strong>
                    {costs.map((c) => (
                      <Chip key={c.kind} tone="warn">
                        {c.text}
                      </Chip>
                    ))}
                  </>
                ) : (
                  <span className="sp-hint">这是最后一镜</span>
                )}
                <span className="sp-top__spacer" />
                {remainingMust.length > 0 ? (
                  <span className="sp-field__remain">
                    还剩必拍 {remainingMust.length} 镜：{remainingMust.map((s) => s.name).join('、')}
                  </span>
                ) : (
                  <span className="sp-field__remain is-done">
                    <Check size={13} /> 必拍已全部完成
                  </span>
                )}
              </div>
            </div>
          </main>

          <p className="sp-field__total sp-hint">
            全程 {field.length} 镜 · 预估 {formatMinutes(field.reduce((sum, s) => sum + durationOf(s), 0))}
            {summary.available > 0 && ` · 可用 ${summary.available} 分钟`}
            {busy && ' · 正在保存…'}
          </p>
        </>
      )}

      <div className="sp-print" ref={printRef} aria-hidden="true">
        <h1>{props.canvas.project_name || doc.title} · 现场单</h1>
        <p>
          {field.length} 镜 · 预估 {formatMinutes(field.reduce((sum, s) => sum + durationOf(s), 0))}
          {board.location ? ' · ' + board.location : ''}
        </p>
        {field.map((s, i) => (
          <article key={s.id} className="sp-print__shot">
            <div className="sp-print__pic">
              <ShotImage shot={s} board={board} sources={sources} />
            </div>
            <div>
              <h2>
                {num(i)} {s.name} · {priorityLabel[priorityOf(s)]} · {statusLabel[statusOf(s)]}
              </h2>
              <p className="sp-print__cue">{spoken(s.cue)}</p>
              {factsOf(s, sources) && (
                <p>
                  {factsOf(s, sources)!.mm} mm · {factsOf(s, sources)!.aspect} · 退距 {distanceOf(s, sources).toFixed(1)} m
                </p>
              )}
              {s.light && <p>用光：{s.light}</p>}
              {(s.practical || s.need) && <p>道具与补拍：{[s.practical, s.need].filter(Boolean).join(' · ')}</p>}
              {factsOf(s, sources)?.lamps.length ? <LightPlan facts={factsOf(s, sources)!} compact /> : null}
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}

function PerformerView({
  shot,
  index,
  total,
  board,
  sources,
  feedback,
  setFeedback,
  onPrev,
  onNext,
  onUnable,
  onClear,
  busy,
}: {
  shot: Shot
  index: number
  total: number
  board: Props['board']
  sources: Props['sources']
  feedback: string
  setFeedback: (v: string) => void
  onPrev: () => void
  onNext: () => void
  onUnable: () => void
  onClear: () => void
  busy: boolean
}) {
  const [asking, setAsking] = useState(false)
  const ref = referenceOf(board, shot.reference)
  return (
    <main className="sp-performer">
      <div className="sp-performer__top">
        <span className="sp-performer__num">
          {num(index)} / {num(total - 1)}
        </span>
        <span className="sp-hint">{shot.name}</span>
        <span className="sp-top__spacer" />
        <StatusPill status={statusOf(shot)} />
      </div>
      <div className="sp-performer__pic" style={{ aspectRatio: factsOf(shot, sources)?.aspect?.replace(':', ' / ') ?? '3 / 4' }}>
        <ShotImage shot={shot} board={board} sources={sources} />
      </div>
      <h2 className="sp-performer__cue">{spoken(shot.cue)}</h2>
      <div className="sp-performer__info">
        {ref && (
          <figure className="sp-performer__ref">
            <div>
              <Picture item={ref} />
            </div>
            <figcaption>
              参考 · {ref.label}
              {ref.note ? ' · ' + ref.note : ''}
            </figcaption>
          </figure>
        )}
        <dl>
          <div>
            <dt>自带道具</dt>
            <dd>{shot.practical || '无'}</dd>
          </div>
          <div>
            <dt>用光</dt>
            <dd>{shot.light || '自然光'}</dd>
          </div>
          <div>
            <dt>地点</dt>
            <dd>{shot.place ?? board.location ?? '未定'}</dd>
          </div>
        </dl>
      </div>
      {shot.performer?.trim() && (
        <div className="sp-field__unable" role="alert">
          <TriangleAlert size={15} /> 已告诉摄影师：{shot.performer.trim()}
          <Button size="sm" variant="ghost" onClick={onClear}>
            撤回
          </Button>
        </div>
      )}
      {asking ? (
        <form
          className="sp-performer__ask"
          onSubmit={(e) => {
            e.preventDefault()
            void onUnable()
            setAsking(false)
          }}
        >
          <label className="sp-label" htmlFor="sp-performer-why">
            哪里做不到？说一句就行（动作、道具、场地）
          </label>
          <textarea
            id="sp-performer-why"
            className="sp-input"
            rows={2}
            placeholder="例如：这个动作膝盖会疼 / 道具没带 / 这里站不下"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="sp-row">
            <Button type="submit" variant="primary" disabled={busy}>
              告诉摄影师
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="danger" icon={<TriangleAlert size={15} />} onClick={() => setAsking(true)}>
          做不到
        </Button>
      )}
      <div className="sp-performer__nav">
        <Button variant="ghost" icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={onPrev}>
          上一镜
        </Button>
        <Button variant="ghost" disabled={index >= total - 1} onClick={onNext}>
          下一镜 <ChevronRight size={16} />
        </Button>
      </div>
      <p className="sp-hint sp-performer__note">
        <ArrowRight size={12} /> 这一页只读出镜需要的内容：画面、口令、参考和自带道具。
      </p>
    </main>
  )
}
