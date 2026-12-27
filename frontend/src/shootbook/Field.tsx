import { LightGuide } from '../shootset/LightGuide.tsx'
import { referenceStudio } from '../shootbinding/version.ts'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  Pause,
  Play,
  Printer,
  RotateCcw,
  UserRound,
  Upload,
} from 'lucide-react'
import { Button, IconButton, Dialog, priorityLabel } from '../shootplan/ui/components.tsx'
import { statusPatch, statusOf, startTimeAt } from '../shootplan/plan.ts'
import { LightPlan } from '../shootdemo/LightPlan.tsx'
import { spoken, preparationLines } from '../shootdemo/checklist.ts'
import { photographer } from '../shootbinding/version.ts'
import { exposureLabel } from '../shootdemo/facts.ts'
import type { Shot } from '../shootdemo/data.ts'
import { Picture } from './Desk.tsx'
import { minute, num, sequence, timing, horizontal } from './schedule.ts'
import type { Book } from './useBook.ts'
import { feedback, handout } from './handout.ts'
import './field.css'

function Timer() {
  const [start, tick] = useState(0)
  const [base, set] = useState(0)
  const [now, read] = useState(0)
  useEffect(() => {
    if (!start) return
    const id = window.setInterval(() => read(Date.now()), 500)
    return () => window.clearInterval(id)
  }, [start])
  const seconds = Math.floor((base + (start ? now - start : 0)) / 1000)
  return (
    <div className="bk-line">
      <Button
        size="sm"
        variant="ghost"
        icon={start ? <Pause size={14} /> : <Play size={14} />}
        onClick={() => {
          const t = Date.now()
          if (start) {
            set(base + t - start)
            tick(0)
          } else {
            read(t)
            tick(t)
          }
        }}
      >
        {start ? '暂停' : '计时'}　{String(Math.floor(seconds / 60)).padStart(2, '0')}:
        {String(seconds % 60).padStart(2, '0')}
      </Button>
      {!start && base > 0 && (
        <IconButton label="归零" onClick={() => set(0)}>
          <RotateCcw size={14} />
        </IconButton>
      )}
    </div>
  )
}

function Facts({ s, b }: { s: Shot; b: Book }) {
  const f = b.factsFor(s)
  const distance = horizontal(f)
  return (
    <div className="bk-facts">
      {f && (
        <strong>
          {f.mm} mm　·　{f.aspect}　·　机高 {f.camera[1].toFixed(2)} m
          {distance != null ? '　·　水平退距 ' + distance + ' m' : ''}
        </strong>
      )}
      {f && !!f.lamps?.length && <LightPlan facts={f} compact />}
      {referenceStudio && !f?.lamps?.length && <LightGuide light={s.light} />}
      {[
        ['计划参数', photographer ? s.settings : ''],
        ['预演曝光', photographer ? exposureLabel(f) : ''],
        ['地点', s.place || b.board.location || b.plan.place],
        ['构图', s.framing],
        ['用光', s.light],
        ['实物', s.practical],
        ['另拍', s.need],
        ['合成', s.composite],
      ].map(([name, value]) =>
        value ? (
          <div className="bk-fact" key={name}>
            <span>{name}</span>
            <div>{value}</div>
          </div>
        ) : null,
      )}
    </div>
  )
}

function Feedback({ s, b }: { s: Shot; b: Book }) {
  const [active, toggle] = useState(false)
  const [note, type] = useState(s.performer ?? '')
  return active ? (
    <form
      className="bk-note"
      onSubmit={(e) => {
        e.preventDefault()
        b.change(s, { performer: note.trim() || '动作需要调整' })
        toggle(false)
      }}
    >
      <input
        className="sp-input"
        aria-label="出镜反馈"
        maxLength={240}
        placeholder="动作不适、服装受限或道具没带"
        value={note}
        onChange={(e) => type(e.target.value)}
      />
      <Button type="submit">记录反馈</Button>
    </form>
  ) : (
    <Button onClick={() => toggle(true)}>{s.performer ? '修改反馈' : '这个动作做不到'}</Button>
  )
}
export function Field({ b }: { b: Book }) {
  const shots = sequence(b.plan, 'field')
  const [person, show] = useState(false)
  const [prep, list] = useState(false)
  const [pending, review] = useState<Map<string, string>>()
  const [working, set] = useState(false)
  const [print, render] = useState(false)
  const pages = useRef<HTMLDivElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLElement>(null)
  const index = Math.max(
    0,
    shots.findIndex((s) => s.id === b.focus),
  )
  const s = shots[index]
  const t = timing(b.plan)
  const items = preparationLines(b.plan.prep)
  const checked = b.board.checked
  const go = (i: number) => {
    b.go('field', shots[i].id)
    scroller.current?.scrollTo(0, 0)
  }
  async function prepare(save: boolean) {
    if (working || !(await b.flush())) return
    set(true)
    render(true)
    try {
      await document.fonts.ready
      for (let i = 0; i < 180; i++) {
        await new Promise((r) => setTimeout(r, 100))
        if (!pages.current) return
        const rows = pages.current.querySelectorAll('article')
        if (
          [...rows].every((r, j) => {
            const sh = shots[j]
            if (!(sh.still || sh.lit || sh.marker || sh.reference || sh.clay)) return true
            return !!r.querySelector('img')?.naturalWidth
          })
        )
          break
        if (i === 179) throw Error('仍有图片未就绪，请检查分镜来源')
      }
      if (!pages.current) return
      if (save) await handout(b.host.id, shots, pages.current)
      else window.print()
    } catch (e) {
      b.report((e as Error).message)
    } finally {
      render(false)
      set(false)
    }
  }
  if (!s) return <Button onClick={() => b.go('gallery')}>回分镜板</Button>
  const start = shots.slice(0, index).every(minute)
    ? startTimeAt(
        b.board,
        shots.slice(0, index).reduce((n, k) => n + (minute(k) ?? 0), 0),
      )
    : ''
  const next = shots.findIndex((x, j) => j > index && statusOf(x) !== 'done')
  const after = next >= 0 ? next : shots.findIndex((x, j) => j !== index && statusOf(x) !== 'done')
  function mark() {
    b.change(s, statusPatch('done'))
    if (after >= 0) go(after)
  }
  return (
    <>
      <header className="bk-field-head">
        <IconButton
          label={person ? '回到摄影师' : '回到分镜板'}
          onClick={() => (person ? show(false) : b.go('gallery'))}
        >
          <ArrowLeft size={18} />
        </IconButton>
        <strong>{person ? '出镜提示' : '现场单'}</strong>
        {!person && (
          <>
            <span className="bk-field-progress">
              {shots.filter((x) => statusOf(x) === 'done').length} / {shots.length} 已拍
            </span>
            <span className="bk-left">
              {t.must.length ? (t.left.length ? '必拍余 ' + t.left.length + ' 镜' : '必拍完成') : ''}
            </span>
          </>
        )}
        <span className="bk-fill" />
        {person ? (
          <Button disabled={working} icon={<Download size={14} />} onClick={() => void prepare(true)}>
            导出离线版
          </Button>
        ) : (
          <>
            <IconButton label="拍摄前准备" onClick={() => list(true)}>
              <ClipboardCheck size={17} />
            </IconButton>
            <IconButton label="导入出镜反馈" onClick={() => upload.current?.click()}>
              <Upload size={17} />
            </IconButton>
            <input
              hidden
              ref={upload}
              type="file"
              accept="application/json"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file)
                  try {
                    review(await feedback(b.host.id, shots, file))
                  } catch (err) {
                    b.report((err as Error).message)
                  }
              }}
            />
            <IconButton label="打印现场单" disabled={working} onClick={() => void prepare(false)}>
              <Printer size={17} />
            </IconButton>
            <Button variant="ghost" icon={<UserRound size={15} />} onClick={() => show(true)}>
              给出镜者看
            </Button>
          </>
        )}
      </header>
      {working && (
        <div className="bk-notice" role="status">
          准备画面中…
        </div>
      )}
      <main className={'bk-field' + (person ? ' bk-person' : '')} ref={scroller}>
        <div className="bk-steps" aria-label="现场顺序">
          {shots.map((item, i) => (
            <button key={item.id} aria-current={s === item} onClick={() => go(i)}>
              <span>{num(i)}</span>
              <strong>{item.name}</strong>
              {!person && (
                <small>
                  {statusOf(item) === 'done'
                    ? '已拍'
                    : statusOf(item) === 'redo'
                      ? '需补拍'
                      : item.priority
                        ? priorityLabel[item.priority]
                        : ''}
                </small>
              )}
            </button>
          ))}
        </div>
        <div className="bk-hero">
          <Picture b={b} s={s} />
        </div>
        <section className="bk-cue">
          <div className="bk-line">
            <span>
              {num(index)} / {shots.length}
            </span>
            <strong>{s.name}</strong>
            {!person && s.priority && <small>{priorityLabel[s.priority]}</small>}
          </div>
          <h1>{spoken(s.cue)}</h1>
          {!!s.performer && (
            <div className="bk-notice">
              反馈 · {s.performer}
              {!person && (
                <Button size="sm" onClick={() => b.change(s, { performer: '' })}>
                  已处理
                </Button>
              )}
            </div>
          )}
          {person ? (
            <Feedback key={s.id} s={s} b={b} />
          ) : (
            <>
              <div className="bk-time">
                {start && <strong>{start}</strong>}
                {minute(s) ? minute(s) + ' 分钟' : '时长待估'}
                <Timer key={s.id} />
              </div>
              <Facts s={s} b={b} />
              <Button variant="ghost" onClick={() => b.go('review', s.id)}>
                调整这一镜
              </Button>
            </>
          )}
        </section>
      </main>
      <footer className="bk-foot">
        <IconButton label="上一镜" disabled={!index} onClick={() => go(index - 1)}>
          <ChevronLeft size={19} />
        </IconButton>
        <span className="bk-next">
          {index < shots.length - 1 ? '下一镜　' + shots[index + 1].name : '已到最后一镜'}
        </span>
        {!person && (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => b.change(s, statusPatch(statusOf(s) === 'redo' ? 'todo' : 'redo'))}
            >
              {statusOf(s) === 'redo' ? '取消补拍' : '需补拍'}
            </Button>
            <Button
              icon={<Check size={16} />}
              variant="primary"
              onClick={() => (statusOf(s) === 'done' ? b.change(s, statusPatch('todo')) : mark())}
            >
              {statusOf(s) === 'done' ? '撤销已拍' : after >= 0 ? '已拍，下一镜' : '标为已拍'}
            </Button>
          </>
        )}
        <IconButton label="下一镜" disabled={index === shots.length - 1} onClick={() => go(index + 1)}>
          <ChevronRight size={19} />
        </IconButton>
      </footer>
      {prep && (
        <Dialog
          title="拍摄前准备"
          close={() => list(false)}
          footer={
            <Button variant="primary" onClick={() => list(false)}>
              回到现场
            </Button>
          }
        >
          {items.length
            ? items.map((item) => (
                <label key={item} className="bk-line">
                  <input
                    type="checkbox"
                    checked={checked.includes(item)}
                    onChange={(e) =>
                      b.conditions({
                        checked: e.target.checked ? [...checked, item] : checked.filter((x) => x !== item),
                      })
                    }
                  />
                  {item}
                </label>
              ))
            : '暂无准备事项，可在拍摄条件里添加。'}
        </Dialog>
      )}
      {pending && (
        <Dialog
          title="核对出镜反馈"
          close={() => review(undefined)}
          footer={
            <Button
              variant="primary"
              onClick={() => {
                b.submit({
                  ...b.plan,
                  shots: b.plan.shots.map((x) =>
                    pending.has(x.id) ? { ...x, performer: pending.get(x.id) } : x,
                  ),
                })
                review(undefined)
              }}
            >
              更新对应反馈
            </Button>
          }
        >
          {shots
            .filter((x) => pending.has(x.id))
            .map((x) => (
              <p key={x.id}>
                {x.name}　{pending.get(x.id)}
              </p>
            ))}
        </Dialog>
      )}
      {print && (
        <div ref={pages} className="bk-print">
          {shots.map((item, i) => (
            <article key={item.id}>
              <h2>
                {num(i)}　{item.name}　{minute(item) ? minute(item) + ' 分钟' : ''}
              </h2>
              <h1>{spoken(item.cue)}</h1>
              <Picture b={b} s={item} />
              <Facts b={b} s={item} />
              {item.performer && <p>出镜反馈　{item.performer}</p>}
            </article>
          ))}
        </div>
      )}
    </>
  )
}
