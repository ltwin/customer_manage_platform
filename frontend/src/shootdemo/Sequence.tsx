import { preferredMode } from './useShotMode.ts'
import { useState } from 'react'
import { Plus, GripVertical, ArrowRight, Copy, Image, Box, ArrowLeft } from 'lucide-react'
import { type Plan, type Board, type Shot, type Reference, newShot, atMarker } from './data.ts'
import { type SceneDocument } from '../creative-scene/api.ts'
import { referenceOf } from './board.ts'
import { Picture } from './Elements.tsx'
import { Guide } from './Guide.tsx'
import { Preview } from './Preview.tsx'

type Sources = Record<string, SceneDocument>

const number = (i: number) => String(i + 1).padStart(2, '0')
export function Adopted({ shot }: { shot: Shot }) {
  return (
    <div className="v8-frame sp-reference">
      <Picture item={{ id: shot.id, source: shot.still, label: shot.name, note: '' }} />
    </div>
  )
}
export function ShotImage({ shot, board, sources }: { shot: Shot; board: Board; sources: Sources }) {
  const ref = referenceOf(board, shot.reference)
  const source = sources[shot.scene + '@' + shot.adopted]
  if (source && shot.marker && !shot.lit && preferredMode(shot) === 'lit')
    return <Preview doc={source} id={shot.marker} lit />
  if (shot.still || shot.lit || shot.clay)
    return <Adopted shot={{ ...shot, still: shot.still || shot.lit || shot.clay! }} />
  if (shot.marker) return <Preview doc={sources[shot.scene + '@' + shot.adopted]} id={shot.marker} />
  if (ref)
    return (
      <div className="v8-frame sp-reference">
        <Picture item={ref} />
      </div>
    )
  if (shot.guide) return <Guide shot={shot} />
  return (
    <div className="v8-frame sp-sketch">
      <Image size={22} strokeWidth={1.2} />
      <span>{shot.framing || '添加构图参考'}</span>
    </div>
  )
}
export function RefChooser({
  items,
  selected,
  choose,
}: {
  items: Reference[]
  selected: string
  choose: (id: string) => void
}) {
  return (
    <div className="sp-source-list">
      {items.map((r, i) => (
        <button key={r.id} aria-pressed={r.id === selected} onClick={() => choose(r.id)}>
          <Picture item={r} />
          <span>
            {number(i)}　{r.label}
          </span>
        </button>
      ))}
      {selected && <button onClick={() => choose('')}>解除引用</button>}
    </div>
  )
}
export default function Sequence({
  plan,
  board,
  sources,
  update,
  go,
  add,
  brief,
  resultsOnly,
}: {
  plan: Plan
  board: Board
  sources: Sources
  update: (p: Partial<Plan>) => void
  go: (id: string) => void
  add: () => void
  resultsOnly?: boolean
  brief: () => void
}) {
  const [drag, setDrag] = useState('')
  const [over, setOver] = useState('')
  function move(from: string, to: string) {
    const list = [...plan.shots],
      a = list.findIndex((x) => x.id === from),
      b = list.findIndex((x) => x.id === to)
    if (a < 0 || b < 0 || a === b) return
    list.splice(b, 0, ...list.splice(a, 1))
    update({ shots: list })
  }
  function duplicate(s: Shot, i: number) {
    const copy = {
      ...s,
      id: newShot('').id,
      name: s.name + ' · 备选',
      protected: false,
      done: false,
      extra: false,
      time: '',
    }
    const shots = [...plan.shots]
    shots.splice(i + 1, 0, copy)
    update({ shots, order: [...plan.order, copy.id] })
    go(copy.id)
  }
  return (
    <div className="v8-scroll sp-page">
      <div className="sp-paper sp-sequence">
        <div className="sp-heading">
          <div>
            <h1>
              组照分镜 <small>{plan.shots.length} 镜</small>
            </h1>
            <small>点击精调 · 拖动调整叙事顺序，现场顺序保持不变</small>
          </div>
          <button className="primary" onClick={add}>
            <Plus size={16} />
            添加镜头
          </button>
        </div>
        <div className="sp-grid">
          {plan.shots.map((s, i) => {
            const pinned = s.adopted && atMarker(sources[s.scene + '@' + s.adopted], s.marker)
            const live = s.marker && atMarker(sources[s.scene + '@'], s.marker)
            const shown = s.adopted ? pinned : live
            const changed = s.follow && live && pinned && live.signature !== pinned.signature
            return (
              <article
                key={s.id}
                draggable
                onDragStart={(e) => {
                  setDrag(s.id)
                  e.dataTransfer.setData('text/plain', s.id)
                }}
                onDragOver={(e) => {
                  if (drag) {
                    e.preventDefault()
                    setOver(s.id)
                  }
                }}
                onDrop={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  move(drag, s.id)
                  setDrag('')
                  setOver('')
                }}
                onDragEnd={() => {
                  setDrag('')
                  setOver('')
                }}
                className={over === s.id ? 'over' : ''}
              >
                <button
                  className="sp-shot-cover"
                  aria-label={'编辑分镜 ' + number(i) + ' ' + s.name}
                  onClick={() => go(s.id)}
                >
                  <ShotImage shot={s} board={board} sources={sources} />
                  <span className="sp-shot-tag">
                    {s.marker ? <Box size={13} /> : <Image size={13} />}
                    {changed
                      ? '来源已更新'
                      : s.adopted || s.still
                        ? '已采用'
                        : s.marker
                          ? '3D 预演'
                          : s.reference
                            ? '参考图'
                            : s.guide
                              ? s.guide + '示意'
                              : '待构图'}
                  </span>
                  <strong>
                    <b>{number(i)}</b>
                    <span>{s.name}</span>
                  </strong>
                </button>
                {resultsOnly && s.cue && <p className="ex-cue">{s.cue}</p>}
                <div>
                  <small>
                    {s.method || '待定'}{' '}
                    {shown
                      ? ' · ' + shown.camera.camera?.focal_mm + ' mm'
                      : s.facts
                        ? ' · ' + s.facts.mm + ' mm'
                        : ''}
                  </small>
                  <GripVertical size={14} />
                  <button
                    aria-label="前移镜头"
                    disabled={!i}
                    onClick={() => move(s.id, plan.shots[i - 1].id)}
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <button
                    aria-label="后移镜头"
                    disabled={i + 1 === plan.shots.length}
                    onClick={() => move(s.id, plan.shots[i + 1].id)}
                  >
                    <ArrowRight size={14} />
                  </button>
                  {!resultsOnly && (
                    <button title="复制为备选" aria-label="复制为备选" onClick={() => duplicate(s, i)}>
                      <Copy size={14} />
                    </button>
                  )}
                </div>
              </article>
            )
          })}
          {!plan.shots.length && (
            <div className="sp-drop">
              <h3>从一个画面开始</h3>
              <p>
                {resultsOnly
                  ? '回到画布，在选片台选一镜，点「收录到策划」。也可以在这里手动添加第一镜。'
                  : '选参考图或直接写下第一个动作。'}
              </p>
              <div>
                <button className="v8-border" onClick={brief}>
                  {resultsOnly ? '查看拍摄概要' : '打开创意与准备'}
                </button>
                <button className="primary" onClick={add}>
                  添加第一镜
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
