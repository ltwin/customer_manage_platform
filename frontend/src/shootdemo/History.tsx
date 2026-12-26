import { useEffect, useRef, useState } from 'react'
import { readRevisions, readRevision, type RevisionItem } from '../creative-scene/api.ts'
import { edition, editionName, sameEdition } from './editions.ts'
import type { Doc, Plan, Shot } from './data.ts'

const brief = { story: '故事', character: '角色', place: '场地', limits: '现场约束', prep: '准备清单' }
const shotFields = {
  name: '镜头名',
  cue: '动作口令',
  method: '制作方式',
  framing: '构图意图',
  light: '光位与曝光',
  need: '补拍与合成素材',
  practical: '现场实物',
  composite: '合成目标',
  reshoot: '补拍原因',
  time: '开拍时间',
}
const author = { photographer: '摄影师', agent: '创作助手', system: '系统' }
export default function History({
  view,
  edit,
  close,
}: {
  view: Doc
  edit: (p: Plan) => void
  close: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const [items, list] = useState<RevisionItem[]>([])
  const [version, select] = useState('')
  const [previous, load] = useState<Plan>()
  const [error, fail] = useState('')
  useEffect(() => {
    const el = modal.current!
    el.showModal()
    void readRevisions(view.id, null)
      .then((r) => {
        list(r.items)
        select(r.items[1]?.revision ?? r.items[0]?.revision ?? '')
      })
      .catch((e) => fail(e.message))
    return () => el.close()
  }, [view.id])
  useEffect(() => {
    if (!version) return
    let dead = false
    void readRevision(view.id, version)
      .then((r) => {
        if (!dead) load((r.view as unknown as { plan: Plan }).plan)
      })
      .catch((e) => {
        if (!dead) fail(e.message)
      })
    return () => {
      dead = true
    }
  }, [version, view.id])
  const changes: { label: string; before: string; now: string; apply: () => void }[] = []
  const current = view.plan
  if (previous) {
    for (const key of Object.keys(brief) as (keyof typeof brief)[]) {
      if (previous[key] !== current[key])
        changes.push({
          label: brief[key],
          before: previous[key],
          now: current[key],
          apply: () => edit({ ...current, [key]: previous[key] }),
        })
    }
    for (const shot of current.shots) {
      const old = previous.shots.find((s) => s.id === shot.id)
      if (!old) continue
      if (!sameEdition(shot, old) && !shot.protected) {
        changes.push({
          label: shot.name + ' · 画面与机位',
          before: editionName(old),
          now: editionName(shot),
          apply: () =>
            edit({
              ...current,
              shots: current.shots.map((s) => (s.id === shot.id ? { ...s, ...edition(old) } : s)),
            }),
        })
      }
      for (const key of Object.keys(shotFields) as (keyof typeof shotFields)[]) {
        if (old[key] === shot[key]) continue
        const patch: Partial<Shot> = { [key]: old[key] }
        changes.push({
          label: shot.name + ' · ' + shotFields[key],
          before: old[key] ?? '',
          now: shot[key] ?? '',
          apply: () =>
            edit({
              ...current,
              shots: current.shots.map((s) => (s.id === shot.id ? { ...s, ...patch } : s)),
            }),
        })
      }
    }
  }
  return (
    <dialog ref={modal} className="v8-history" aria-label="策划修改记录" onCancel={close}>
      <div className="v8-line">
        <strong>策划修改记录</strong>
        <button onClick={close}>完成</button>
      </div>
      <label>
        对照版本
        <select
          value={version}
          onChange={(e) => {
            load(undefined)
            fail('')
            select(e.target.value)
          }}
        >
          {items.map((r) => (
            <option key={r.revision} value={r.revision}>
              v{r.revision}　{author[r.actor_kind]}　{new Date(r.created_at).toLocaleString('zh-CN')}
            </option>
          ))}
        </select>
      </label>
      <p>与当前 v{view.revision} 按镜号取回画面、机位或单项笔记。取回后自动另存，现场记录保持不变。</p>
      {error ? (
        <p role="alert">{error}</p>
      ) : !previous ? (
        <p>读取中…</p>
      ) : !changes.length ? (
        <p>没有可取回的差异。</p>
      ) : (
        changes.map(({ label, before, now, apply }, i) => (
          <article key={i}>
            <div className="v8-line">
              <strong>{label}</strong>
              <button className="v8-border" onClick={apply}>
                取回该项
              </button>
            </div>
            <small>对照 v{version}</small>
            <p>{before || '空'}</p>
            <small>当前内容</small>
            <p>{now || '空'}</p>
          </article>
        ))
      )}
    </dialog>
  )
}
