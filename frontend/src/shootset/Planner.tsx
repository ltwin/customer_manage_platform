import type { Canvas } from '../creative-canvas/editor/api.ts'
import { Script } from './Script.tsx'
import { intentStudio } from '../shootbinding/version.ts'
import { Evidence } from './Evidence.tsx'
import { useContext, useState } from 'react'
import { ChevronDown, ChevronUp, ArrowRight, Pencil, Plus, Trash } from 'lucide-react'
import { RoomContext } from '../shootroom/host.ts'
import { ratios, directionMessage, type DirectionBrief } from '../shootstudio/direction.ts'
import { useSelection } from './useSelection.ts'
import { numberLabel } from './choices.ts'
import { fromProposal, changeRow, replaceRow, reorder, methods, ready, type SetDraft } from './group.ts'
import { LensFields } from './LensFields.tsx'
import { compositionLabel } from './optics.ts'
import { Picker } from './Picker.tsx'
import './set.css'

export type PanelProps = {
  canvas?: Canvas
  checkpoint?: (next: SetDraft) => Promise<void>
  g: SetDraft
  update: (g: SetDraft) => void
  storage: string
  locked?: boolean
}
export type ReviewProps = PanelProps & {
  close: () => void
  pending?: boolean
  notice: (row: SetDraft['rows'][number]) => React.ReactNode
}
export function Planner({
  value,
  canvas,
  storage,
  locked,
  history,
  sentAt,
}: {
  value: DirectionBrief
  canvas?: Canvas
  storage: string
  locked?: boolean
  history?: boolean
  sentAt?: string
}) {
  const {
    g,
    update,
    checkpoint,
    loading,
    error: warning,
    conflict,
  } = useSelection(storage, () => fromProposal(value))
  const scripted = intentStudio && !!value.source
  const [detail, open] = useState('')
  const [legacy, archive] = useState(false)
  const [editing, edit] = useState(!value.source)
  const [error, fail] = useState('')
  const room = useContext(RoomContext)
  if (loading) return <small>读取选片…</small>
  if (conflict) return <small role="alert">{warning}</small>
  const confirm = () => {
    if (!ready(g)) return
    update({ ...g, stage: 'pick' })
  }
  const audition = () => {
    try {
      room.current?.follow(
        directionMessage({ subject: g.subject, shots: g.rows }, true),
        'shoot-audition',
        true,
      )
    } catch (e) {
      fail((e as Error).message)
    }
  }
  if (scripted && !detail && !(legacy && g.stage === 'pick'))
    return (
      <Script
        canvas={canvas}
        checkpoint={checkpoint}
        g={g}
        storage={storage}
        update={update}
        locked={locked}
        history={history}
        sentAt={sentAt}
        edit={(id) => {
          open(id)
          edit(true)
        }}
        restore={
          g.removed?.length && g.rows.length < 8
            ? () => update({ ...g, rows: [...g.rows, g.removed!.at(-1)!], removed: g.removed!.slice(0, -1) })
            : undefined
        }
        archive={
          g.stage === 'pick' && (g.plan || g.jobs?.length || g.rows.some((s) => s.pictures.length))
            ? () => archive(true)
            : undefined
        }
      />
    )
  if (g.stage === 'pick' && (!scripted || legacy))
    return <Picker g={g} update={update} storage={storage} locked={locked} />
  return (
    <section className="rs-planner" aria-label="整组方向">
      <div className="rs-bar">
        <strong>{scripted ? '修改分镜' : '整组方向'}</strong>
        <small>{g.rows.length} 镜</small>
        {!locked && (
          <button
            className="rs-end"
            onClick={() => {
              if (scripted) open('')
              edit(!editing)
            }}
          >
            <Pencil size={13} />
            {editing ? '完成调整' : '调整'}
          </button>
        )}
      </div>
      <details>
        <summary>角色与现场条件</summary>
        <p>{g.subject}</p>
      </details>
      {g.rows.map((s, i) =>
        scripted && detail !== s.id ? null : (
          <article key={s.id}>
            <div className="rs-bar">
              <small>{numberLabel(i)}</small>
              <b>{s.title.replace(/^\d+\s*[·.、-]\s*/, '') || '新增镜头'}</b>
              <small className="rs-end">{s.method || '待选'}</small>
            </div>
            <small>{[compositionLabel(s), s.mood, s.story].filter(Boolean).join(' · ')}</small>
            {editing && !locked ? (
              <div className="rs-fields">
                <div className="rs-bar">
                  <select
                    aria-label="制作方式"
                    value={s.method}
                    onChange={(e) => update(changeRow(g, s.id, { method: e.target.value }, scripted))}
                  >
                    <option disabled value="">
                      待选
                    </option>
                    {methods.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                  <select
                    aria-label="画幅"
                    value={s.aspect}
                    onChange={(e) => update(changeRow(g, s.id, { aspect: e.target.value }, scripted))}
                  >
                    {ratios.map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                  <button
                    className="rs-end"
                    aria-label="上移"
                    disabled={!i}
                    onClick={() => update(reorder(g, i, i - 1))}
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    aria-label="下移"
                    disabled={i === g.rows.length - 1}
                    onClick={() => update(reorder(g, i, i + 1))}
                  >
                    <ChevronDown size={16} />
                  </button>
                  <button
                    disabled={g.rows.length === 1}
                    aria-label="移除"
                    onClick={() => {
                      if (scripted) open('')
                      update({
                        ...g,
                        rows: g.rows.filter((r) => r.id !== s.id),
                        removed: [...(g.removed ?? []), s],
                      })
                    }}
                  >
                    <Trash size={14} />
                  </button>
                </div>
                <LensFields
                  shot={s}
                  lensOnly
                  auto="待定"
                  change={(patch) => update(changeRow(g, s.id, patch, scripted))}
                />
                {(
                  [
                    ['title', '镜名'],
                    ['story', '连续组名'],
                    ['mood', '情绪'],
                    ['framing', '景别'],
                    ['beat', '动作'],
                    ['camera', '机位补充'],
                    ['light', '光线'],
                    ['practical', '现场'],
                    ['post', '后期'],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k}>
                    {label}
                    <textarea
                      aria-label={label}
                      rows={k === 'beat' ? 2 : 1}
                      value={s[k] ?? ''}
                      onChange={(e) => update(changeRow(g, s.id, { [k]: e.target.value }, scripted))}
                    />
                  </label>
                ))}
                {s.stale && s.method && (
                  <button onClick={() => update(replaceRow(g, s.id, { stale: false, prompt: '' }))}>
                    已核对现场与后期分工，清除旧提示词
                  </button>
                )}
              </div>
            ) : (
              <>
                <p>{s.beat}</p>
                <Evidence shot={s} />
                <details>
                  <summary>机位、用光与分工</summary>
                  {[s.camera, s.light, s.practical, s.post].map(
                    (v, j) =>
                      v && (
                        <p key={j}>
                          {['机位', '用光', '现场', '后期'][j]}　{v}
                        </p>
                      ),
                  )}
                </details>
              </>
            )}
            {s.stale && (
              <p role="status">制作方式变更，请重新核对这镜的机位、共用灯位和拍摄素材。原图留存。</p>
            )}
          </article>
        ),
      )}
      {editing && !scripted && (
        <div className="rs-bar">
          <button
            disabled={g.rows.length >= 8}
            onClick={() =>
              update({
                ...g,
                rows: [
                  ...g.rows,
                  ...fromProposal({
                    subject: '',
                    shots: [{ title: '', beat: '', framing: '', mood: '', aspect: '2:3' }],
                  }).rows,
                ],
              })
            }
          >
            <Plus size={14} />
            加一镜
          </button>
          {!!g.removed?.length && (
            <button
              onClick={() =>
                update({ ...g, rows: [...g.rows, g.removed!.at(-1)!], removed: g.removed!.slice(0, -1) })
              }
              disabled={g.rows.length >= 8}
            >
              恢复移除
            </button>
          )}
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      {scripted && (
        <button className="rs-primary" onClick={() => open('')}>
          返回脚本
        </button>
      )}
      {!scripted && !locked && (
        <div className="rs-bar rs-actions">
          {value.source && (
            <button onClick={audition} disabled={!ready(g)}>
              先试摆白模
            </button>
          )}
          <button className="rs-primary" disabled={!ready(g)} onClick={confirm}>
            {intentStudio ? '选用已有图片' : '确认方向，选参考'}
            <ArrowRight size={14} />
          </button>
        </div>
      )}
    </section>
  )
}
