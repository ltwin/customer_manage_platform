import { exposureLabel } from '../shootdemo/facts.ts'
import { referenceStudio, photographer, poseStudio } from '../shootbinding/version.ts'
import { Direct } from './Direct.tsx'
import { useState, useRef, type DragEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Clock3,
  GripVertical,
  ImagePlus,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { Button, Dialog, Field, IconButton, priorityLabel, Segmented } from '../shootplan/ui/components.tsx'
import { ShotImage } from '../shootdemo/Sequence.tsx'
import type { OrderKey, Shot } from '../shootdemo/data.ts'
import { orderLabels, startTimeAt } from '../shootplan/plan.ts'
import { arrange, horizontal, minute, num, sequence, timing, changeover } from './schedule.ts'
import type { Book } from './useBook.ts'

export function Picture({ b, s }: { b: Book; s: Shot }) {
  return (
    <div className="bk-photo">
      <ShotImage board={b.board} sources={b.sources} shot={s} />
    </div>
  )
}
export function Priority({ b, s }: { b: Book; s: Shot }) {
  return (
    <select
      aria-label="优先级"
      className={'bk-priority ' + (s.priority ?? '')}
      value={s.priority ?? ''}
      onChange={(e) => b.change(s, { priority: (e.target.value || undefined) as Shot['priority'] })}
    >
      <option value="">待定</option>
      {Object.entries(priorityLabel).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  )
}
export function Duration({ b, s }: { b: Book; s: Shot }) {
  return (
    <label className="bk-min">
      <input
        type="number"
        min={1}
        max={1440}
        aria-label="预估分钟"
        placeholder="—"
        value={minute(s) ?? ''}
        onChange={(e) =>
          b.change(
            s,
            {
              time: '',
              duration: Math.min(1440, Math.max(0, Math.round(Number(e.target.value)))) || undefined,
            },
            true,
          )
        }
      />
      分
    </label>
  )
}
function Settings({ b, close }: { b: Book; close: () => void }) {
  const { board, plan } = b
  return (
    <Dialog
      title="拍摄条件"
      close={close}
      footer={
        <Button variant="primary" onClick={close}>
          完成
        </Button>
      }
    >
      <div className="bk-settings">
        <div className="bk-pair">
          <Field label="场地">
            <input
              className="sp-input"
              value={board.location}
              placeholder="场馆或集合点"
              onChange={(e) => b.conditions({ location: e.target.value })}
            />
          </Field>
          <Field label="可用时间（分钟）">
            <input
              className="sp-input"
              type="number"
              min={1}
              placeholder={String(timing(plan).limit ?? '未定')}
              value={board.minutes}
              onChange={(e) => b.conditions({ minutes: e.target.value })}
            />
          </Field>
        </div>
        <div className="bk-pair">
          <Field label="拍摄日期">
            <input
              type="date"
              className="sp-input"
              value={board.day}
              onChange={(e) => b.conditions({ day: e.target.value })}
            />
          </Field>
          <Field label="开拍">
            <input
              type="time"
              className="sp-input"
              value={board.start}
              onChange={(e) => b.conditions({ start: e.target.value })}
            />
          </Field>
        </div>
        {(
          [
            ['story', '创意方向'],
            ['character', '出镜与造型'],
            ['place', '场地说明'],
            ['limits', '器材与限制'],
            ['prep', '拍摄前准备 · 每行一项'],
          ] as const
        ).map(([key, label]) => (
          <Field key={key} label={label}>
            <textarea
              className="sp-input"
              rows={key === 'prep' ? 5 : 2}
              value={plan[key]}
              onChange={(e) => b.submit({ ...plan, [key]: e.target.value }, key)}
            />
          </Field>
        ))}
      </div>
    </Dialog>
  )
}

export function Desk({ b }: { b: Book }) {
  const { plan, board, go } = b
  const list = b.mode === 'list'
  const [order, setOrder] = useState<OrderKey>('field')
  const key = list ? order : 'story'
  const shots = sequence(plan, key)
  const [drag, grab] = useState('')
  const [over, hover] = useState('')
  const [settings, show] = useState(false)
  const [line, write] = useState('')
  const [draft, expand] = useState(false)
  const [drop, light] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const observed = shots.map((s) => ({ ...s, facts: b.factsFor(s) }))
  const t = timing({ ...plan, shots: observed })
  const importFiles = (files: File[]) => void b.upload(files)
  function receive(e: DragEvent) {
    e.preventDefault()
    light(false)
    if (e.dataTransfer.files.length) importFiles([...e.dataTransfer.files])
  }
  const action = (
    <Button
      icon={<ImagePlus size={16} />}
      disabled={b.busy}
      variant={shots.length ? 'default' : 'primary'}
      onClick={() => file.current?.click()}
    >
      导入图片
    </Button>
  )
  const form = (
    <form
      className="bk-draft"
      onSubmit={(e) => {
        e.preventDefault()
        if (!line.trim()) return
        b.add(line)
        write('')
        expand(false)
      }}
    >
      <input
        className="sp-input"
        placeholder="写下想拍的瞬间，例如冲出人群后，她第一次回头"
        aria-label="一句话起草"
        value={line}
        onChange={(e) => write(e.target.value)}
      />
      <Button type="submit" disabled={!line.trim()} icon={<Plus size={15} />}>
        添加
      </Button>
    </form>
  )
  return (
    <main
      className={'bk-scroll' + (drop ? ' bk-dropping' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          light(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) light(false)
      }}
      onDrop={receive}
    >
      <input
        type="file"
        multiple
        hidden
        ref={file}
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => {
          importFiles([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <div className="bk-content">
        <div className="bk-intitle">
          <div>
            <h1>
              {photographer ? (list ? '拍摄清单' : '分镜') : list ? '拍摄排期' : '组照分镜'}
              <small>{num(shots.length - 1)} 镜</small>
            </h1>
            <div className="bk-data">
              {board.location && <span>{board.location}</span>}
              {shots.length > 0 && (
                <>
                  <span>
                    <Clock3 size={14} />{' '}
                    {t.pending
                      ? (t.total ? '已排 ' + t.total + ' 分钟 · ' : '') + t.pending + ' 镜待估'
                      : t.total + ' 分钟'}
                    {t.limit ? ' / ' + t.limit + ' 分钟' : ''}
                  </span>
                  {t.remaining != null && (
                    <span className={t.remaining < 0 ? 'bk-warn' : ''}>
                      {t.remaining < 0 ? '超时 ' + -t.remaining : '余量 ' + t.remaining} 分钟
                    </span>
                  )}
                  {!!t.must.length && <span>必拍 {t.must.length} 镜</span>}
                  {!!t.maxLights && <span>单镜最多 {t.maxLights} 盏灯</span>}
                </>
              )}
            </div>
          </div>
          <div className="bk-row">
            <Button variant="ghost" icon={<SlidersHorizontal size={15} />} onClick={() => show(true)}>
              拍摄条件
            </Button>
            {!!shots.length && (
              <>
                {action}
                <Button icon={<Plus size={15} />} onClick={() => expand(!draft)}>
                  加一镜
                </Button>
              </>
            )}
          </div>
        </div>
        {!photographer && b.host.agentOpen && !!shots.length && <Direct b={b} review />}
        {draft && !!shots.length && form}
        {!shots.length ? (
          <div className="bk-empty">
            <Upload size={32} strokeWidth={1.3} />
            <h2>把参考图拖到这里</h2>
            <p>每张图成为一镜，也可以先写想法。</p>
            <div className="bk-row">
              {action}
              <Direct b={b} />
            </div>
            {form}
          </div>
        ) : (
          <>
            {list && (
              <div className="bk-toolbar">
                <Segmented
                  label="排序依据"
                  value={order}
                  options={(['field', 'story', 'delivery'] as const).map((value) => ({
                    value,
                    label: orderLabels[value],
                  }))}
                  onChange={setOrder}
                />
                <span>拖动排列，仅调整{orderLabels[key]}顺序</span>
              </div>
            )}
            <div
              className={list ? 'bk-table' : 'bk-gallery'}
              data-group={
                (referenceStudio &&
                  shots.length === 3 &&
                  shots.every((s) => s.still) &&
                  /21:9|16:9|3:2/.test(shots[0].framing) &&
                  /2:3|3:4|4:5/.test(shots[1].framing) &&
                  /16:9|3:2|21:9/.test(shots[2].framing)) ||
                undefined
              }
            >
              {shots.map((s, i) => {
                const offset = shots.slice(0, i).reduce((n, v) => n + (minute(v) ?? 0), 0)
                const begin =
                  key === 'field' && shots.slice(0, i).every(minute)
                    ? startTimeAt(board, offset) || '+' + offset + ' 分'
                    : ''
                const change = list && key === 'field' && i ? changeover(observed[i - 1], observed[i]) : ''
                const move = (to: number) => b.submit(arrange(plan, key, i, to))
                const f = observed[i].facts
                const info = [
                  f?.mm ? f.mm + ' mm' : '',
                  f?.aspect || (referenceStudio ? s.framing : undefined),
                  photographer && f?.lamps?.length ? f.lamps.length + ' 盏灯' : '',
                  s.method === '待定' ? '' : s.method,
                ]
                  .filter(Boolean)
                  .join('　·　')
                const handle = (
                  <button
                    type="button"
                    className="bk-grip"
                    aria-label={'移动第 ' + (i + 1) + ' 镜'}
                    title="拖动或按上下键排序"
                    onKeyDown={(e) => {
                      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
                        e.preventDefault()
                        move(i + (e.key === 'ArrowUp' ? -1 : 1))
                      }
                    }}
                  >
                    <GripVertical size={15} />
                    {num(i)}
                  </button>
                )
                return (
                  <article
                    key={s.id}
                    data-shot={s.id}
                    className={'bk-card' + (over === s.id ? ' bk-over' : '')}
                    draggable
                    onDragStart={(e) => {
                      if ((e.target as Element).closest('input,textarea,select')) {
                        e.preventDefault()
                        return
                      }
                      e.currentTarget
                        .querySelector<HTMLButtonElement>('.bk-grip')
                        ?.focus({ preventScroll: true })
                      e.dataTransfer.setData('text/plain', s.id)
                      grab(s.id)
                    }}
                    onDragEnd={() => {
                      grab('')
                      hover('')
                    }}
                    onDragOver={(e) => {
                      if (drag) {
                        e.preventDefault()
                        hover(s.id)
                      }
                    }}
                    onDrop={(e) => {
                      if (!drag) return
                      e.preventDefault()
                      e.stopPropagation()
                      b.submit(
                        arrange(
                          plan,
                          key,
                          shots.findIndex((x) => x.id === drag),
                          i,
                        ),
                      )
                      grab('')
                      hover('')
                    }}
                  >
                    {change && <small className="bk-transition">{change}</small>}
                    {list && handle}
                    <button
                      className="bk-open"
                      aria-label={'预演 ' + s.name}
                      style={
                        referenceStudio && !list && s.still && s.framing.match(/\d+:\d+/)
                          ? { aspectRatio: s.framing.match(/\d+:\d+/)![0].replace(':', '/'), height: 'auto' }
                          : undefined
                      }
                      onClick={() => go('review', s.id)}
                    >
                      <Picture b={b} s={s} />
                      {!list && (
                        <>
                          <span className="bk-caption">
                            {s.still
                              ? poseStudio
                                ? '采用图'
                                : '成图'
                              : s.lit || (photographer && f?.lit)
                                ? '试灯'
                                : s.marker || s.clay
                                  ? '白模'
                                  : s.reference
                                    ? '参考'
                                    : '草稿'}
                          </span>
                          <ArrowUpRight size={18} />
                        </>
                      )}
                    </button>
                    <div className="bk-ident">
                      <div className="bk-line">
                        {!list && handle}
                        {photographer ? (
                          <button className="pc-title" onClick={() => go('review', s.id)}>
                            {s.name}
                          </button>
                        ) : (
                          <input
                            aria-label="镜头名"
                            value={s.name}
                            onChange={(e) => b.change(s, { name: e.target.value }, true)}
                          />
                        )}
                        {!list && s.priority === 'must' && <span>必拍</span>}
                      </div>
                      {photographer ? (
                        <div className="pc-cue">{s.cue || s.framing}</div>
                      ) : (
                        <textarea
                          aria-label="动作口令"
                          rows={2}
                          placeholder={s.framing || '添加动作口令'}
                          value={s.cue}
                          onChange={(e) => b.change(s, { cue: e.target.value }, true)}
                        />
                      )}
                      <div className="bk-meta">
                        {info}
                        {list && horizontal(f) != null ? '  ·  ' + horizontal(f) + ' m' : ''}
                        {!list && minute(s) ? '　·　' + minute(s) + ' 分钟' : ''}
                      </div>
                      {photographer && list && (
                        <div className="bk-meta">
                          {s.settings || (exposureLabel(f) ? '预演 · ' + exposureLabel(f) : '曝光待测')}
                        </div>
                      )}
                      {s.performer && <small className="bk-warn">出镜者反馈 · {s.performer}</small>}
                    </div>
                    {list && (
                      <>
                        <div className="bk-slot">
                          <small>{begin || '时长'}</small>
                          <Duration b={b} s={s} />
                          <Priority b={b} s={s} />
                        </div>
                        <div className="bk-place">
                          {photographer ? (
                            <div className="pc-list-info">
                              <strong>{s.place || board.location || '地点待定'}</strong>
                              <span>
                                {s.light || (f?.lamps.length ? f.lamps.map((l) => l.name).join('、') : '')}
                              </span>
                              <span>{[s.outfit, s.practical].filter(Boolean).join(' · ')}</span>
                            </div>
                          ) : (
                            (
                              [
                                ['place', '地点'],
                                ['outfit', '服装'],
                                ['light', '用光'],
                                ['practical', '实物'],
                              ] as const
                            ).map(([k, label]) => (
                              <label key={k}>
                                {label}
                                <input
                                  aria-label={label}
                                  placeholder={k === 'place' ? board.location || '待定' : '待定'}
                                  value={s[k] ?? ''}
                                  onChange={(e) => b.change(s, { [k]: e.target.value }, true)}
                                />
                              </label>
                            ))
                          )}
                        </div>
                        <div className="bk-actions">
                          <IconButton label="提前" disabled={!i} onClick={() => move(i - 1)}>
                            <ArrowUp size={15} />
                          </IconButton>
                          <IconButton
                            label="延后"
                            disabled={i === shots.length - 1}
                            onClick={() => move(i + 1)}
                          >
                            <ArrowDown size={15} />
                          </IconButton>
                          <IconButton label="移除分镜" disabled={s.protected} onClick={() => b.remove(s)}>
                            <Trash2 size={15} />
                          </IconButton>
                        </div>
                      </>
                    )}
                  </article>
                )
              })}
            </div>
          </>
        )}
        {settings && <Settings b={b} close={() => show(false)} />}
      </div>
    </main>
  )
}
