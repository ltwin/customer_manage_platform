import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Link,
  Printer,
  RotateCcw,
  Users,
  Expand,
  Minimize,
} from 'lucide-react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { atMarker, type Plan, type Board, type Shot } from './data.ts'
import { spoken } from './checklist.ts'
import { checkItems } from './board.ts'
import { LightPlan } from './LightPlan.tsx'
import { generationDemo } from '../shootbinding/version.ts'
import { cameraLabel } from './facts.ts'
import { ShotImage } from './Sequence.tsx'
import { ModeImage, Modes, type TakeView } from './ShotModes.tsx'
import { storedFacts, preferredMode, viewID } from './useShotMode.ts'
import './field.css'

type Sources = Record<string, SceneDocument>
type Props = {
  title: string
  board: Board
  plan: Plan
  sources: Sources
  revision: string
  sync: string
  initial: string
  error: string
  reload: () => void
  flush: () => Promise<boolean>
  url: string
  back: () => void
  go: (id: string) => void
  add: () => void
  change: (shot: Shot, patch: Partial<Shot>) => void
  update: (patch: Partial<Plan>) => void
}
const number = (index: number) => String(index + 1).padStart(2, '0')
const source = (s: Shot, sources: Sources) => sources[s.scene + '@' + s.adopted]
const statusOf = (s: Shot) => (s.done ? '已拍' : '未拍') + (s.extra ? ' · 需补拍' : '')
const cue = (s: Shot) => spoken(s.cue)
function isWideShot(shot: Shot) {
  const [w, h] = storedFacts(shot)?.aspect?.split(':').map(Number) ?? []
  return w > h
}
function FieldImage({
  shot,
  board,
  sources,
  mode,
  change,
}: {
  shot: Shot
  board: Board
  sources: Sources
  mode: TakeView
  change?: (mode: TakeView) => void
}) {
  const scene = source(shot, sources)
  if (shot.marker && (scene || shot[mode]))
    return (
      <>
        <ModeImage shot={shot} scene={scene} mode={mode} />
        {change && scene && <Modes mode={mode} change={change} final={!!shot.still} />}
      </>
    )
  if (shot.marker && !scene && !shot[mode]) return <div className="v8-frame">暂时读不到分镜，请核对来源</div>
  return <ShotImage shot={shot} board={board} sources={sources} />
}
function Instructions({
  shot: s,
  sources,
  print = false,
}: {
  shot: Shot
  sources: Sources
  print?: boolean
}) {
  const f = atMarker(source(s, sources), s.marker)?.facts ?? storedFacts(s)
  return (
    <>
      <div className="sf-spec">
        {s.method} · {s.still || s.adopted ? '已采用' : '待定稿'}
        {f && '　' + cameraLabel(f)}
      </div>
      <dl className="sf-notes">
        {s.framing && (
          <>
            <dt>构图</dt>
            <dd>{s.framing}</dd>
          </>
        )}
        {s.practical && (
          <>
            <dt>实物</dt>
            <dd>{s.practical.replace(/^现场实物\s*[：:]\s*/, '')}</dd>
          </>
        )}
        {!!f?.props.length && (
          <>
            <dt>模型</dt>
            <dd>
              {f.props.join('、')}
              {!s.practical && ' · 实物待确认'}
            </dd>
          </>
        )}
        {s.light && (
          <>
            <dt>用光</dt>
            <dd>{s.light}</dd>
          </>
        )}
        {s.composite && s.method.includes('合成') && (
          <>
            <dt>合成</dt>
            <dd>{s.composite}</dd>
          </>
        )}
        {s.need && (
          <>
            <dt>另拍素材</dt>
            <dd>{s.need.replace(/^另拍素材\s*[：:]\s*/, '')}</dd>
          </>
        )}
      </dl>
      {f ? <LightPlan facts={f} compact={print} /> : s.marker ? <p>机位和灯位待核对</p> : null}
    </>
  )
}
function Checklist({ plan, board }: { plan: Plan; board: Board }) {
  return (
    <div className="sf-checks">
      {checkItems(plan.prep).map((x, i) => (
        <span key={i} data-done={board.checked.includes(x)}>
          {board.checked.includes(x) ? '✓ ' : '□ '}
          {x}
        </span>
      ))}
    </div>
  )
}

export function FieldSheet({
  title,
  board,
  plan,
  sources,
  revision,
  sync,
  initial,
  error,
  reload,
  flush,
  url,
  back,
  go,
  add,
  change,
  update,
}: Props) {
  const [views, setViews] = useState<Record<string, TakeView>>({})
  const chosen = (t: Shot) => views[viewID(t)] ?? preferredMode(t)
  const [performer, setPerformer] = useState(false)
  const [zoom, enlarge] = useState(false)
  const [focus, select] = useState(initial || plan.order[0])
  const [hint, feedback] = useState('')
  const [printing, prepare] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const shots = new Map(plan.shots.map((s) => [s.id, s]))
  const all = plan.order.map((id) => shots.get(id)).filter((s): s is Shot => !!s)
  const confirmed = all.filter((s) => s.still || s.adopted)
  const queue = performer ? confirmed : all
  const index = Math.max(
      0,
      queue.findIndex((s) => s.id === focus),
    ),
    s = queue[index]
  const shotNo = (item: Shot) => number(plan.shots.indexOf(item))
  const progress = queue.filter((a) => a.done).length + ' / ' + queue.length + ' 已拍'
  const retakes = queue.filter((a) => a.extra)
  const meta = [board.day, board.start, board.location || plan.place, '策划 v' + revision]
    .filter(Boolean)
    .join(' · ')
  useEffect(() => {
    scroller.current?.scrollTo(0, 0)
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [s?.id, index, performer])
  const jump = (to: number) => {
    if (queue[to]) {
      select(queue[to].id)
      feedback('')
    }
  }
  function reorder(delta: number) {
    const order = queue.map((t) => t.id)
    order.splice(index + delta, 0, ...order.splice(index, 1))
    update({ order })
    select(s.id)
  }
  async function print() {
    if (!(await flush())) return
    prepare(true)
    await new Promise((r) => requestAnimationFrame(r))
    try {
      await document.fonts.ready
      const ready = () =>
        [...sheet.current!.querySelectorAll<HTMLElement>('[data-image]')].every((el) => {
          const img = el.querySelector('img')
          return (img?.complete && img.naturalWidth) || el.querySelector('.sp-tile,.sp-failed')
        })
      for (let i = 0; i < 160 && sheet.current && !ready(); i++) await new Promise((r) => setTimeout(r, 125))
      if (!sheet.current) return
      if (
        (!ready() || sheet.current.querySelector('.sp-failed')) &&
        !confirm('部分分镜未能载入，仍要打印已就绪的画面和文字吗？')
      )
        return
      window.print()
    } finally {
      prepare(false)
    }
  }
  async function copy() {
    if (!(await flush())) return
    try {
      await navigator.clipboard.writeText(url)
      feedback('已复制本机现场单链接，含摄影师信息。给出镜者请使用简版 PDF。')
    } catch {
      feedback(url)
    }
  }
  const arrows = (e: React.KeyboardEvent) => {
    e.stopPropagation()
    if (
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLInputElement ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey
    )
      return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      jump(index + (e.key === 'ArrowLeft' ? -1 : 1))
    }
    if (e.key === 'Escape') {
      if (zoom) enlarge(false)
      else if (performer) setPerformer(false)
      else back()
    }
  }
  return createPortal(
    <section
      className="v8-editor sf-host"
      aria-label="现场单"
      data-actor={performer}
      data-studio-print={generationDemo || undefined}
      data-zoom={zoom}
      onKeyDown={arrows}
    >
      <div className="sf-top">
        <button onClick={back} disabled={printing} aria-label="回到策划">
          <ArrowLeft /> <span>策划</span>
        </button>
        <strong title={title}>{title}</strong>
        <small role="status">{!performer && sync + ' · v' + revision}</small>
        {s && (
          <>
            {!performer && (
              <button onClick={() => void copy()} title="复制本机现场单链接" aria-label="复制本机现场单链接">
                <Link />
              </button>
            )}
            <button
              onClick={() => setPerformer(!performer)}
              title={'只展示已采用的 ' + confirmed.length + ' 镜'}
              disabled={!performer && !confirmed.length}
              aria-pressed={performer}
            >
              <Users />
              {performer ? '摄影师视图' : '给出镜者看'}
            </button>
            <button
              onClick={() => void print()}
              disabled={printing}
              title="打印 / PDF"
              aria-label="打印 / PDF"
            >
              <Printer />
              <span>{printing ? '准备中…' : '打印 / PDF'}</span>
            </button>
          </>
        )}
      </div>
      {error && !performer && (
        <div className="v8-alert" role="alert">
          {error}
          <button onClick={reload}>读取最新版本</button>
          <button onClick={() => void flush()}>重试保存</button>
        </div>
      )}
      {hint && !performer && (
        <div className="sf-hint" role="status">
          {hint}
          <button onClick={() => feedback('')}>关闭</button>
        </div>
      )}
      {!s ? (
        <div className="sf-empty">
          <ClipboardList size={36} />
          {performer ? (
            <>
              <h2>暂无已采用分镜</h2>
              <button onClick={() => setPerformer(false)}>摄影师视图</button>
            </>
          ) : (
            <>
              <h2>现场单还没有分镜</h2>
              <button className="primary" onClick={add}>
                添加第一镜
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="sf-work">
            {!performer && (
              <aside className="sf-list">
                <div className="sf-progress">
                  <b>现场顺序</b>
                  <span>{progress}</span>
                  <progress
                    value={queue.filter((t) => t.done).length}
                    max={queue.length}
                    aria-label="拍摄进度"
                  />
                  {retakes.length > 0 && (
                    <button
                      onClick={() =>
                        jump(queue.indexOf(retakes.find((t) => queue.indexOf(t) > index) ?? retakes[0]))
                      }
                    >
                      待补拍 {retakes.length} 镜 <ChevronRight />
                    </button>
                  )}
                </div>
                <nav aria-label="按现场顺序选镜">
                  {queue.map((t, i) => (
                    <button
                      key={t.id}
                      title={t.name + ' · ' + statusOf(t)}
                      aria-label={'第 ' + shotNo(t) + ' 镜 ' + t.name + ' · ' + statusOf(t)}
                      onClick={() => jump(i)}
                      aria-pressed={i === index}
                      ref={i === index ? active : null}
                    >
                      <b>{shotNo(t)}</b>
                      <span>
                        {t.name}
                        <small>
                          {t.time} {statusOf(t)}
                        </small>
                      </span>
                      {t.extra ? <RotateCcw /> : t.done ? <Check /> : null}
                    </button>
                  ))}
                </nav>
                <div className="sf-move">
                  <button onClick={() => reorder(-1)} disabled={!index} aria-label="现场提前">
                    <ArrowUp />
                    <span>提前</span>
                  </button>
                  <button
                    onClick={() => reorder(1)}
                    disabled={index + 1 === queue.length}
                    aria-label="现场延后"
                  >
                    <ArrowDown />
                    <span>延后</span>
                  </button>
                </div>
              </aside>
            )}
            <div className="sf-scroll" ref={scroller}>
              <article className="sf-current">
                <div className="sf-shot-title">
                  <b>{shotNo(s)}</b>
                  <h1>{s.name}</h1>
                  {s.time && <time>{s.time}</time>}
                </div>
                <div className="sf-photo">
                  <FieldImage
                    shot={s}
                    board={board}
                    sources={sources}
                    mode={chosen(s)}
                    change={
                      performer || zoom
                        ? undefined
                        : (mode) => setViews((prev) => ({ ...prev, [viewID(s)]: mode }))
                    }
                  />
                  <button aria-label={zoom ? '退出大图' : '查看大图'} onClick={() => enlarge(!zoom)}>
                    {zoom ? <Minimize /> : <Expand />}
                  </button>
                </div>
                <div className="sf-cue" data-long={s.cue.length > 52} data-empty={!s.cue.trim()}>
                  <span>动作口令</span>
                  <p>{cue(s)}</p>
                  {!performer && !s.cue.trim() && (
                    <button onClick={() => change(s, { cue: '自由发挥' })}>设为自由发挥</button>
                  )}
                </div>
              </article>
              {!performer && (
                <aside className="sf-info">
                  <div className="sf-row">
                    <b>{statusOf(s)}</b>
                    <button onClick={() => go(s.id)}>
                      编辑分镜 <ChevronRight />
                    </button>
                  </div>
                  {s.extra && (
                    <label className="sf-reason">
                      补拍原因
                      <textarea
                        key={s.id}
                        rows={2}
                        aria-label="补拍原因"
                        placeholder="如眼神错开，再拍一次对视"
                        value={s.reshoot ?? ''}
                        onChange={(e) => change(s, { reshoot: e.target.value })}
                      />
                    </label>
                  )}
                  <Instructions shot={s} sources={sources} />
                  {plan.prep && (
                    <details>
                      <summary>准备清单</summary>
                      <Checklist plan={plan} board={board} />
                    </details>
                  )}
                  {meta && <small>{meta}</small>}
                </aside>
              )}
            </div>
          </div>
          <div className="sf-bar">
            <button disabled={!index} aria-label="上一镜" onClick={() => jump(index - 1)}>
              <ChevronLeft />
              <span>上一镜</span>
            </button>
            <span aria-live="polite">
              {index + 1} / {queue.length}
            </span>
            {!performer && (
              <>
                <button
                  className="sf-done"
                  aria-pressed={s.done}
                  onClick={() => change(s, { done: !s.done })}
                >
                  <Check />
                  {s.done ? '已拍' : '标为已拍'}
                </button>
                <button
                  className="sf-more"
                  aria-pressed={s.extra}
                  onClick={() => {
                    change(s, { extra: !s.extra })
                    if (!s.extra)
                      requestAnimationFrame(() =>
                        scroller.current?.querySelector('textarea')?.scrollIntoView({ block: 'nearest' }),
                      )
                  }}
                >
                  <RotateCcw />
                  {s.extra ? '需补拍' : '标记补拍'}
                </button>
              </>
            )}
            <button disabled={index === queue.length - 1} aria-label="下一镜" onClick={() => jump(index + 1)}>
              <span>下一镜</span>
              <ChevronRight />
            </button>
          </div>
          <div className="sf-paper" ref={sheet}>
            <div className="sf-paper-title">
              <h1>{title}</h1>
              <b>
                {performer ? '出镜者分镜' : '现场单 · ' + progress + ' · ' + retakes.length + ' 镜需补拍'}
              </b>
              <div>{performer ? [board.day, board.start].filter(Boolean).join(' · ') : meta}</div>
              {!performer && plan.prep && <Checklist plan={plan} board={board} />}
            </div>
            {queue.map((t, i) => (
              <article key={t.id} data-wide={(generationDemo && isWideShot(t)) || undefined}>
                <div className="sf-paper-head">
                  <strong>
                    {shotNo(t)}　{t.name}
                  </strong>
                  <span>
                    {t.time}　现场 {number(i)}
                    {!performer && '　·　v' + revision}
                  </span>
                </div>
                <div className="sf-paper-body">
                  <div
                    className="sf-paper-image"
                    data-image={t.marker || t.still || t.reference || undefined}
                  >
                    <FieldImage key={chosen(t)} shot={t} board={board} sources={sources} mode={chosen(t)} />
                  </div>
                  <div>
                    {!performer && <b className="sf-status">{statusOf(t)}</b>}
                    <h3>{cue(t)}</h3>
                    {!performer && (
                      <>
                        {t.extra && (
                          <p>
                            <b>补拍原因　</b>
                            {t.reshoot?.trim() || '原因待确认'}
                          </p>
                        )}
                        <Instructions shot={t} sources={sources} print />
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </section>,
    document.body,
  )
}
