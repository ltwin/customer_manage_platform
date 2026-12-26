import { useMemo, useRef, useState, type DragEvent } from 'react'
import {
  ArrowRight,
  Camera,
  Check,
  GripVertical,
  ImagePlus,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import type { OrderKey, Shot, ShotPriority, ShotStatus } from '../shootdemo/data.ts'
import { atMarker } from '../shootdemo/data.ts'
import { ShotImage } from '../shootdemo/Sequence.tsx'
import type { WorkspaceProps } from './App.tsx'
import { sourceKey, type Sources } from './sources.ts'
import {
  costBetween,
  durationOf,
  formatMinutes,
  moveItem,
  orderHints,
  orderLabels,
  orderedShots,
  priorityOf,
  startTimeAt,
  statusOf,
  statusPatch,
  summaryOf,
  withOrder,
} from './plan.ts'
import { suggestionsOf } from './suggestions.ts'
import { SuggestionList } from './Suggestions.tsx'
import { uploadReferences } from './upload.ts'
import {
  Button,
  Card,
  Chip,
  Field,
  IconButton,
  Segmented,
  StatusPill,
  cx,
  priorityOptions,
  statusLabel,
} from './ui/components.tsx'

type Props = WorkspaceProps & {
  order: OrderKey
  setOrder: (order: OrderKey) => void
  fieldOrder: Shot[]
  setFieldOrder: (ids: string[]) => void
}

const num = (i: number) => String(i + 1).padStart(2, '0')

function distanceOf(shot: Shot, sources: Sources) {
  const facts = shot.facts ?? atMarker(sources[sourceKey(shot)], shot.marker)?.facts
  if (!facts) return
  let min = Infinity
  for (const p of facts.people) {
    const d = Math.hypot(facts.camera[0] - p.at[0], facts.camera[1] - p.at[1], facts.camera[2] - p.at[2])
    if (d < min) min = d
  }
  return {
    facts,
    mm: facts.mm,
    aspect: facts.aspect,
    distance: Number.isFinite(min) ? min : 0,
    lamps: facts.lamps.length,
    props: facts.props,
  }
}

function statusOptions(): { value: ShotStatus; label: string }[] {
  return (['todo', 'done', 'redo'] as const).map((value) => ({ value, label: statusLabel[value] }))
}

export function PlanDesk({
  doc,
  plan,
  board,
  sources,
  error,
  sync,
  update,
  change,
  add,
  remove,
  go,
  openCanvas,
  order,
  setOrder,
  setFieldOrder,
}: Props) {
  const shots = useMemo(() => orderedShots(plan, order), [plan, order])
  const summary = useMemo(() => summaryOf(plan, sources, board), [plan, sources, board])
  const suggestions = useMemo(() => suggestionsOf(plan, sources, board), [plan, sources, board])
  const [dragId, setDragId] = useState('')
  const [overId, setOverId] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  function reorder(fromId: string, toId: string) {
    if (!fromId || !toId || fromId === toId) return
    const ids = shots.map((s) => s.id)
    const from = ids.indexOf(fromId),
      to = ids.indexOf(toId)
    if (from < 0 || to < 0) return
    const next = moveItem(ids, from, to)
    if (order === 'field') setFieldOrder(next)
    else update(withOrder(plan, order, next))
  }

  async function startFromFiles(files: File[]) {
    if (!files.length || busy) return
    setBusy(true)
    setNote('正在导入参考图…')
    try {
      const refs = await uploadReferences(files, setNote)
      const first = refs[0]
      update({
        ...plan,
        board: { ...board, refs: [...board.refs, ...refs] },
      })
      if (plan.shots.length === 0 && first) {
        add({ name: first.label === '其他' ? '第一镜' : first.label, reference: first.id, priority: 'must' })
      }
      setNote(`已加入 ${refs.length} 张参考图`)
    } catch (e) {
      setNote((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function startFromText(text: string) {
    const line = text.trim()
    if (!line) return
    const name = line.replace(/^[，。,.!?！？\s]+/, '').slice(0, 14) || '第一镜'
    const s = add({ name, cue: line, priority: 'must' })
    setNote(`已加入「${s.name}」，可以继续补机位、用光与时长`)
    listRef.current?.querySelector<HTMLElement>('[data-shot="' + s.id + '"]')?.scrollIntoView({ block: 'nearest' })
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    if (dragId && overId) reorder(dragId, overId)
    setDragId('')
    setOverId('')
  }

  const fieldOrder = orderedShots(plan, 'field')

  return (
    <div className="sp-desk">
      <SummaryBar
        summary={summary}
        shots={plan.shots}
        onRisk={(shot) => {
          if (shot) listRef.current?.querySelector<HTMLElement>('[data-shot="' + shot + '"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }}
        onOpenField={() => go('field')}
      />

      <div className="sp-desk__body">
        <main className="sp-desk__main" ref={listRef}>
          <div className="sp-desk__bar">
            <Segmented
              label="计划顺序"
              value={order}
              options={(['story', 'delivery', 'field'] as const).map((key) => ({
                value: key,
                label: orderLabels[key],
                title: orderHints[key],
              }))}
              onChange={setOrder}
            />
            <span className="sp-hint sp-desk__hint">{orderHints[order]}</span>
            <span className="sp-top__spacer" />
            {plan.shots.length > 0 && (
              <Button size="sm" icon={<Plus size={15} />} onClick={() => add()}>
                添加镜头
              </Button>
            )}
          </div>

          {!plan.shots.length ? (
            <DraftEntry
              busy={busy}
              note={note}
              onText={startFromText}
              onFiles={(files) => void startFromFiles(files)}
              onPick={() => fileInput.current?.click()}
              onAsk={openCanvas}
              fileInput={
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  hidden
                  onChange={(e) => {
                    void startFromFiles(Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
              }
            />
          ) : (
            <div className="sp-list" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
              {shots.map((s, i) => (
                <div key={s.id} data-shot={s.id} className={cx('sp-list__item', overId === s.id && dragId !== s.id && 'is-over')}>
                  {order === 'field' && i > 0 && (
                    <CostRow
                      costs={costBetween(fieldOrder[i - 1], s, board)}
                      start={startTimeAt(board, fieldOrder.slice(0, i).reduce((sum, x) => sum + durationOf(x), 0))}
                    />
                  )}
                  <ShotCard
                    shot={s}
                    index={i}
                    board={board}
                    sources={sources}
                    start={order === 'field' ? startTimeAt(board, fieldOrder.slice(0, i).reduce((sum, x) => sum + durationOf(x), 0)) : ''}
                    dragging={dragId === s.id}
                    onDragStart={() => setDragId(s.id)}
                    onDragEnd={() => {
                      setDragId('')
                      setOverId('')
                    }}
                    onDragOver={() => setOverId(s.id)}
                    onMove={(by) => {
                      const ids = shots.map((x) => x.id)
                      const to = i + by
                      if (to < 0 || to >= ids.length) return
                      const next = moveItem(ids, i, to)
                      if (order === 'field') setFieldOrder(next)
                      else update(withOrder(plan, order, next))
                    }}
                    change={(patch) => change(s, patch)}
                    openPrevis={() => go('previs', { shot: s.id, order })}
                    openField={() => go('field', { shot: s.id })}
                    remove={() => {
                      if (confirm('从策划移除「' + s.name + '」？3D 场景与参考图保留。')) remove(s)
                    }}
                  />
                </div>
              ))}
              <div className="sp-list__foot">
                <Button size="sm" icon={<Plus size={15} />} onClick={() => add()}>
                  添加镜头
                </Button>
                <span className="sp-hint">拖动左侧把手调整顺序</span>
              </div>
            </div>
          )}
        </main>

        <aside className="sp-desk__side">
          <RhythmStrip shots={fieldOrder} board={board} sources={sources} />
          <Conditions plan={plan} board={board} update={update} doc={doc} />
          <Card className="sp-side-card sp-ai-card">
            <h3>
              <Sparkles size={14} /> 助手建议
            </h3>
            <SuggestionList
              suggestions={suggestions}
              empty="目前没有需要改的地方。可以继续补画面和口令。"
              onApply={(shotId, patch) => {
                const target = plan.shots.find((s) => s.id === shotId)
                if (target) change(target, patch)
              }}
              onAction={(kind, shotId) => {
                if (kind === 'order') setOrder('field')
                else if (kind === 'field') go('field', shotId ? { shot: shotId } : undefined)
                else go('previs', shotId ? { shot: shotId, order } : { order })
              }}
              onAsk={openCanvas}
            />
          </Card>
          {error && <p className="sp-error">{error}</p>}
          <p className="sp-hint sp-sync">保存状态：{error || sync || '已保存'}</p>
        </aside>
      </div>
    </div>
  )
}

function SummaryBar({
  summary,
  shots,
  onRisk,
  onOpenField,
}: {
  summary: ReturnType<typeof summaryOf>
  shots: Shot[]
  onRisk: (shot?: string) => void
  onOpenField: () => void
}) {
  const pct = summary.mustTotal ? Math.round((summary.mustDone / summary.mustTotal) * 100) : 0
  return (
    <section className="sp-summary" aria-label="计划摘要">
      <div className="sp-summary__stat">
        <span>镜数</span>
        <strong>{summary.count}</strong>
      </div>
      <div className="sp-summary__stat">
        <span>总时长</span>
        <strong>{formatMinutes(summary.totalMinutes)}</strong>
        {summary.available > 0 && (
          <small className={summary.totalMinutes > summary.available ? 'is-over' : ''}>
            可用 {summary.available} 分钟
          </small>
        )}
      </div>
      <div className="sp-summary__stat sp-summary__stat--wide">
        <span>必拍完成度</span>
        <strong>
          {summary.mustDone} / {summary.mustTotal}
        </strong>
        <div
          className="sp-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={summary.mustTotal || 1}
          aria-valuenow={summary.mustDone}
          aria-label="必拍完成度"
        >
          <i style={{ width: pct + '%' }} />
        </div>
      </div>
      <div className="sp-summary__stat sp-summary__stat--wide">
        <span>器材并集</span>
        <div className="sp-summary__chips">
          {summary.gear.length ? (
            summary.gear.slice(0, 6).map((g) => <Chip key={g}>{g}</Chip>)
          ) : (
            <small>暂无预演器材</small>
          )}
          {summary.gear.length > 6 && <Chip>+{summary.gear.length - 6}</Chip>}
        </div>
      </div>
      <div className="sp-summary__stat">
        <span>风险</span>
        <strong className={summary.risks.length ? 'is-warn' : ''}>{summary.risks.length}</strong>
        <small>
          {summary.risks.filter((r) => r.tone === 'danger').length} 项需先处理
        </small>
      </div>
      <span className="sp-top__spacer" />
      {shots.length > 0 && (
        <Button size="sm" variant="primary" onClick={onOpenField} icon={<Check size={14} />}>
          打开现场单
        </Button>
      )}
      {summary.risks[0] && (
        <button type="button" className="sp-summary__risk" onClick={() => onRisk(summary.risks[0].shot)}>
          {summary.risks[0].text}
        </button>
      )}
    </section>
  )
}

function DraftEntry({
  busy,
  note,
  onText,
  onFiles,
  onPick,
  onAsk,
  fileInput,
}: {
  busy: boolean
  note: string
  onText: (text: string) => void
  onFiles: (files: File[]) => void
  onPick: () => void
  onAsk: () => void
  fileInput: React.ReactNode
}) {
  const [text, setText] = useState('')
  const [over, setOver] = useState(false)
  return (
    <Card className="sp-draft">
      <div
        className={cx('sp-draft__drop', over && 'is-over')}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setOver(true)
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files))
        }}
      >
        {fileInput}
        <ImagePlus size={26} strokeWidth={1.4} />
        <strong>拖入一张参考图，或贴一句话</strong>
        <p>先有画面，再补机位、口令和时长。不需要先填问卷，也不用先叫助手。</p>
        <div className="sp-draft__actions">
          <Button variant="primary" icon={<Upload size={15} />} disabled={busy} onClick={onPick}>
            选择参考图
          </Button>
          <Button variant="ghost" icon={<Sparkles size={15} />} onClick={onAsk}>
            让助手全程策划
          </Button>
        </div>
      </div>
      <form
        className="sp-draft__line"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim()) return
          onText(text)
          setText('')
        }}
      >
        <label className="sp-sr" htmlFor="sp-draft-line">
          一句话描述想拍的画面
        </label>
        <input
          id="sp-draft-line"
          className="sp-input"
          placeholder="例如：黄昏海堤，回头望向镜头，留出远处的海"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" variant="primary" disabled={!text.trim() || busy}>
          开始起草
        </Button>
      </form>
      {(note || busy) && (
        <p className="sp-hint" role="status">
          {busy ? '正在处理…' : note}
        </p>
      )}
    </Card>
  )
}

function CostRow({ costs, start }: { costs: ReturnType<typeof costBetween>; start: string }) {
  if (!costs.length && !start) return null
  return (
    <div className="sp-cost">
      {start && <span className="sp-cost__time">{start}</span>}
      {costs.map((c) => (
        <Chip key={c.kind} tone="warn">
          {c.text}
        </Chip>
      ))}
    </div>
  )
}

function ShotCard({
  shot,
  index,
  board,
  sources,
  start,
  dragging,
  onDragStart,
  onDragEnd,
  onDragOver,
  onMove,
  change,
  openPrevis,
  openField,
  remove,
}: {
  shot: Shot
  index: number
  board: WorkspaceProps['board']
  sources: Sources
  start: string
  dragging: boolean
  onDragStart: () => void
  onDragEnd: () => void
  onDragOver: () => void
  onMove: (by: number) => void
  change: (patch: Partial<Shot>) => void
  openPrevis: () => void
  openField: () => void
  remove: () => void
}) {
  const d = distanceOf(shot, sources)
  const status = statusOf(shot)
  const priority = priorityOf(shot)
  const ratio = d ? d.aspect.replace(':', ' / ') : '3 / 2'
  const place = shot.place ?? board.location
  return (
    <Card
      className={cx('sp-shot', dragging && 'is-dragging', status === 'done' && 'is-done')}
      onDragOver={(e) => {
        e.preventDefault()
        onDragOver()
      }}
    >
      <div
        className="sp-shot__handle"
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        title="拖动调整顺序"
        aria-label={'拖动第 ' + (index + 1) + ' 镜'}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            onMove(-1)
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            onMove(1)
          }
        }}
      >
        <GripVertical size={16} />
      </div>
      <div className="sp-shot__pic" style={{ aspectRatio: ratio }}>
        <ShotImage shot={shot} board={board} sources={sources} />
        {shot.marker && !shot.still && (
          <span className="sp-shot__badge">{shot.adopted ? '已用' : '预演'}</span>
        )}
      </div>
      <div className="sp-shot__body">
        <div className="sp-shot__head">
          <span className="sp-shot__num">{num(index)}</span>
          <input
            className="sp-input sp-input--bare sp-shot__name"
            aria-label="镜头名"
            value={shot.name}
            onChange={(e) => change({ name: e.target.value })}
          />
          {start && <Chip tone="warn">{start}</Chip>}
          <StatusPill status={status} />
        </div>
        <div className="sp-shot__cue">
          <textarea
            className="sp-input sp-input--bare"
            aria-label="动作口令"
            rows={2}
            placeholder="写一句能当场照做的口令"
            value={shot.cue}
            onChange={(e) => change({ cue: e.target.value })}
          />
        </div>
        <div className="sp-shot__grid">
          <div className="sp-shot__cell">
            <span>机位与焦段</span>
            {d ? (
              <button type="button" className="sp-link" onClick={openPrevis}>
                <Camera size={13} /> {d.mm} mm · {d.aspect} · 距人物 {d.distance.toFixed(1)} m
              </button>
            ) : shot.framing ? (
              <p>{shot.framing}</p>
            ) : (
              <button type="button" className="sp-link" onClick={openPrevis}>
                <Camera size={13} /> 去预演室定机位
              </button>
            )}
          </div>
          <div className="sp-shot__cell">
            <span>用光</span>
            <input
              className="sp-input sp-input--bare"
              aria-label="用光"
              placeholder={d?.lamps ? `预演里有 ${d.lamps} 盏灯` : '自然光 / 主灯位置'}
              value={shot.light}
              onChange={(e) => change({ light: e.target.value })}
            />
          </div>
          <div className="sp-shot__cell">
            <span>预估时长</span>
            <label className="sp-duration">
              <input
                className="sp-input sp-input--bare"
                type="number"
                min={1}
                max={240}
                aria-label="预估时长（分钟）"
                value={durationOf(shot)}
                onChange={(e) => change({ duration: Math.max(1, Number(e.target.value) || 1) })}
              />
              <small>分钟</small>
            </label>
          </div>
          <div className="sp-shot__cell">
            <span>地点与退距</span>
            <input
              className="sp-input sp-input--bare"
              aria-label="地点"
              placeholder={board.location || '地点'}
              value={place}
              onChange={(e) => change({ place: e.target.value })}
            />
            <small>{d ? `退距 ${d.distance.toFixed(1)} m` : board.location ? '' : '未定地点'}</small>
          </div>
          <div className="sp-shot__cell sp-shot__cell--wide">
            <span>依赖（道具 / 器材 / 合成）</span>
            <input
              className="sp-input sp-input--bare"
              aria-label="依赖"
              placeholder={d?.props.length ? '预演道具：' + d.props.join('、') : '道具、器材或合成素材'}
              value={shot.practical ?? ''}
              onChange={(e) => change({ practical: e.target.value })}
            />
            {shot.method !== '待定' && <Chip>{shot.method}</Chip>}
          </div>
        </div>
      </div>
      <div className="sp-shot__ops">
        <div className="sp-shot__priority">
          <Segmented
            size="sm"
            label="优先级"
            value={priority}
            options={priorityOptions}
            onChange={(value: ShotPriority) => change({ priority: value })}
          />
        </div>
        <div className="sp-shot__status">
          <Segmented
            size="sm"
            label="状态"
            value={status}
            options={statusOptions()}
            onChange={(value: ShotStatus) => change(statusPatch(value))}
          />
        </div>
        <span className="sp-top__spacer" />
        <IconButton label="上移" size="sm" disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowRight size={15} style={{ transform: 'rotate(-90deg)' }} />
        </IconButton>
        <IconButton label="下移" size="sm" onClick={() => onMove(1)}>
          <ArrowRight size={15} style={{ transform: 'rotate(90deg)' }} />
        </IconButton>
        <Button size="sm" variant="ghost" onClick={openPrevis}>
          预演
        </Button>
        <Button size="sm" variant="ghost" onClick={openField}>
          现场
        </Button>
        <IconButton label="移除镜头" size="sm" onClick={remove}>
          <Trash2 size={15} />
        </IconButton>
      </div>
    </Card>
  )
}

function RhythmStrip({ shots, board, sources }: { shots: Shot[]; board: WorkspaceProps['board']; sources: Sources }) {
  const rows = shots.map((s) => {
    const d = distanceOf(s, sources)
    return { shot: s, mm: d?.mm, aspect: d?.aspect }
  })
  return (
    <Card className="sp-side-card">
      <h3>组照节奏</h3>
      {rows.length === 0 ? (
        <p className="sp-hint">加入镜头后，这里会显示焦段与画幅分布。</p>
      ) : (
        <div className="sp-rhythm" role="list" aria-label="组照节奏条">
          {rows.map((r, i) => {
            const prev = rows[i - 1]
            const repeat = !!(prev && r.mm && prev.mm && Math.abs(prev.mm - r.mm) <= 5 && prev.aspect === r.aspect)
            return (
              <div
                key={r.shot.id}
                role="listitem"
                className={cx('sp-rhythm__cell', repeat && 'is-repeat')}
                title={(r.mm ? r.mm + ' mm · ' + r.aspect : '未定焦段') + (repeat ? ' · 与上一镜同焦段同画幅' : '')}
              >
                <span className="sp-rhythm__pic">
                  <ShotImage shot={r.shot} board={board} sources={sources} />
                </span>
                <small>{r.mm ? r.mm + 'mm' : '—'}</small>
                <small>{r.aspect ?? ''}</small>
                {repeat && <i aria-label="与上一镜重复" />}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

function Conditions({
  plan,
  board,
  update,
  doc,
}: {
  plan: WorkspaceProps['plan']
  board: WorkspaceProps['board']
  update: WorkspaceProps['update']
  doc: WorkspaceProps['doc']
}) {
  const [open, setOpen] = useState(false)
  const boardPatch = (patch: Partial<typeof board>) => update({ board: { ...board, ...patch } })
  return (
    <Card className="sp-side-card sp-conditions">
      <div className="sp-side-card__head">
        <h3>现场条件</h3>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '收起' : '编辑'}
        </Button>
      </div>
      {!open ? (
        <dl className="sp-conditions__list">
          <div>
            <dt>场地</dt>
            <dd>{board.location || '未填写'}</dd>
          </div>
          <div>
            <dt>时间</dt>
            <dd>
              {board.day || '未定日期'} {board.start || ''} {board.minutes ? '· 可用 ' + board.minutes + ' 分钟' : ''}
            </dd>
          </div>
          <div>
            <dt>类别</dt>
            <dd>{board.category || '未填写'}</dd>
          </div>
          <div>
            <dt>参考图</dt>
            <dd>{board.refs.length} 张</dd>
          </div>
        </dl>
      ) : (
        <div className="sp-conditions__form">
          <Field label="场地">
            <input className="sp-input" value={board.location} onChange={(e) => boardPatch({ location: e.target.value })} />
          </Field>
          <div className="sp-row">
            <Field label="日期">
              <input className="sp-input" value={board.day} onChange={(e) => boardPatch({ day: e.target.value })} />
            </Field>
            <Field label="开拍时间">
              <input className="sp-input" type="time" value={board.start} onChange={(e) => boardPatch({ start: e.target.value })} />
            </Field>
            <Field label="可用（分钟）">
              <input
                className="sp-input"
                type="number"
                min={0}
                value={board.minutes}
                onChange={(e) => boardPatch({ minutes: e.target.value })}
              />
            </Field>
          </div>
          <Field label="拍摄类别">
            <input className="sp-input" value={board.category} onChange={(e) => boardPatch({ category: e.target.value })} />
          </Field>
          <details className="sp-more">
            <summary>创意与限制（可选）</summary>
            <Field label="故事">
              <textarea
                className="sp-input"
                rows={3}
                value={plan.story}
                onChange={(e) => update({ story: e.target.value })}
              />
            </Field>
            <Field label="角色">
              <textarea
                className="sp-input"
                rows={2}
                value={plan.character}
                onChange={(e) => update({ character: e.target.value })}
              />
            </Field>
            <Field label="场地描述">
              <textarea className="sp-input" rows={2} value={plan.place} onChange={(e) => update({ place: e.target.value })} />
            </Field>
            <Field label="限制">
              <textarea className="sp-input" rows={2} value={plan.limits} onChange={(e) => update({ limits: e.target.value })} />
            </Field>
            <Field label="准备清单">
              <textarea className="sp-input" rows={3} value={plan.prep} onChange={(e) => update({ prep: e.target.value })} />
            </Field>
            <small className="sp-hint">计划：{doc.title}</small>
          </details>
        </div>
      )}
    </Card>
  )
}
