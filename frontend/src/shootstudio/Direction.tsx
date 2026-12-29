import { Planner } from '../shootset/Planner.tsx'
import { scopeKey, StudyConversation } from '../shootset/scope.ts'
import { useContext, useEffect, useState } from 'react'
import { Pencil, X, Plus } from 'lucide-react'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { completed, result } from '../shootroom/takes.ts'
import { RoomContext } from '../shootroom/host.ts'
import { roomRecord } from '../shootroom/records.ts'
import { directionMessage, ratios, type DirectionBrief, type ShotDirection } from './direction.ts'
import './direction.css'

export function Direction(props: ResultProps) {
  const { blocks, running, latest, readOnly } = props
  const b = completed(blocks, ['propose_shots']).at(-1)
  const [entry, set] = useState<{ id: string; brief: DirectionBrief }>()
  const [reopen, resume] = useState('')
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!b) return
    let live = true
    fail(false)
    void roomRecord(b)
      .then((record) => {
        const brief = result(record) as DirectionBrief
        directionMessage(brief)
        if (live) set({ id: b.id, brief })
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [b, attempt])
  if (!b) return null
  if (failed)
    return (
      <button type="button" onClick={() => retry((n) => n + 1)}>
        重新读取分镜方向
      </button>
    )
  if (entry?.id === b.id && entry.brief.source)
    return (
      <StudyConversation.Provider value={props.conversation}>
        <Planner
          key={b.id}
          value={entry.brief}
          canvas={props.canvas}
          history={!latest}
          sentAt={props.sentAt}
          storage={scopeKey(props) + '.direction.' + b.id}
          locked={!!running || readOnly}
        />
      </StudyConversation.Provider>
    )
  return entry?.id === b.id ? (
    <>
      <DirectionCard
        key={b.id}
        value={entry.brief}
        locked={!!running || !!readOnly || (!latest && reopen !== b.id)}
      />
      {!latest && !readOnly && reopen !== b.id && (
        <button className="sd-resume" type="button" onClick={() => resume(b.id)}>
          沿用这个方向
        </button>
      )}
    </>
  ) : null
}
export function DirectionCard({ value, locked }: { value: DirectionBrief; locked: boolean }) {
  const [edit, change] = useState(false)
  const [skip, without] = useState(false)
  const [draft, set] = useState(value)
  const [err, fail] = useState('')
  const room = useContext(RoomContext)
  const update = (shots: ShotDirection[]) => set({ ...draft, shots })
  const patch = (index: number, part: Partial<ShotDirection>) =>
    update(draft.shots.map((s, i) => (i === index ? { ...s, ...part } : s)))
  const editing = edit && !locked
  function send() {
    try {
      const message = directionMessage(draft, skip)
      fail('')
      room.current?.follow(message, 'shoot-audition', true)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const shots = draft.shots
  return (
    <section className="sd-directions" aria-label="分镜方向">
      <header>
        <strong>分镜方向</strong>
        <span>{shots.length} 镜</span>
        {!locked && (
          <button type="button" onClick={() => change(!edit)}>
            {editing ? (
              '完成调整'
            ) : (
              <>
                <Pencil size={13} />
                修改
              </>
            )}
          </button>
        )}
      </header>
      {editing ? (
        <textarea
          aria-label="角色与现场"
          rows={2}
          maxLength={240}
          value={draft.subject}
          onChange={(e) => set({ ...draft, subject: e.target.value })}
        />
      ) : (
        <p>{draft.subject}</p>
      )}
      {shots.map((s, i) => (
        <article key={i}>
          <b>{String(i + 1).padStart(2, '0')}</b>
          {editing ? (
            <div className="sd-edit">
              {(
                [
                  ['title', '镜名', 32],
                  ['story', '连续组名，留空独立', 28],
                  ['mood', '情绪与风格', 42],
                  ['framing', '景别', 20],
                  ['beat', '捕捉的瞬间', 90],
                ] as const
              ).map(([key, name, max]) => (
                <label key={key}>
                  {name}
                  <input
                    aria-label={'第' + (i + 1) + '镜' + name}
                    maxLength={max}
                    value={s[key] ?? ''}
                    onChange={(e) => patch(i, { [key]: e.target.value })}
                  />
                </label>
              ))}
            </div>
          ) : (
            <div>
              <strong>{s.title}</strong>
              <p>{s.beat}</p>
              <small>
                {s.story ? '连续 · ' + s.story + '　' : shots.length > 1 ? '独立　' : ''}
                {s.mood} · {s.framing}
              </small>
            </div>
          )}
          <div>
            {locked ? (
              <small>{s.aspect}</small>
            ) : (
              <select
                aria-label={'第' + (i + 1) + '镜画幅'}
                value={s.aspect}
                onChange={(e) => patch(i, { aspect: e.target.value })}
              >
                {ratios.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            )}
            {editing && shots.length > 1 && (
              <button
                type="button"
                aria-label={'移除第' + (i + 1) + '镜'}
                onClick={() => update(shots.filter((_, n) => n !== i))}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </article>
      ))}
      {editing && shots.length < 8 && (
        <button type="button" onClick={() => update([...shots, { ...shots.at(-1)!, title: '', beat: '' }])}>
          <Plus size={14} />
          加一镜
        </button>
      )}
      {err && <p role="alert">{err}</p>}
      {!locked && (
        <footer>
          <label title="交由只读子代理看图，会使用当前模型额度">
            <input type="checkbox" checked={!skip} onChange={() => without(!skip)} />
            独立审片
          </label>
          <button className="sd-confirm" type="button" onClick={send}>
            确认并试摆
          </button>
        </footer>
      )}
    </section>
  )
}
