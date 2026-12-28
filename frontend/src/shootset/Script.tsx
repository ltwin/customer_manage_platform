import { useState, useContext } from 'react'
import { ChevronDown, Pencil, ImageOff } from 'lucide-react'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { RoomContext } from '../shootroom/host.ts'
import { numberLabel } from './choices.ts'
import { Generation } from './Generation.tsx'
import { CandidateReview } from './CandidateReview.tsx'
import { chosen, ready } from './group.ts'
import { Photo } from './Picker.tsx'
import type { PanelProps } from './Planner.tsx'
import { compositionLabel } from './optics.ts'

import './compact.css'

export function Script({
  g,
  update,
  storage,
  locked,
  edit,
  archive,
  restore,
  history,
}: PanelProps & {
  edit: (id: string) => void
  archive?: () => void
  restore?: () => void
  history?: boolean
}) {
  const room = useContext(RoomContext)
  const [picking, pick] = useState(false)
  const candidates = g.rows.some((s) => s.pictures.length)
  const pending = g.jobs?.some((j) => !j.done)
  const panel = {
    g,
    storage,
    update: (draft: PanelProps['g']) => update({ ...draft, stage: 'plan' }),
    locked,
  }
  const [expanded, show] = useState('')

  const [reopened, open] = useState(false)
  const review = !history || reopened || !!pending
  const ids = [...new Set(g.rows.flatMap((r) => r.pick_revisions ?? []))]
  const nodes = ids.map((id) =>
    room.current?.host.canvas.nodes.find(
      (n) => n.data.content_revision_id === id && n.content?.kind === 'image',
    ),
  )
  const thumbs = useThumbnails(nodes.map((n) => n?.content))
  const unavailable = nodes.some((n) => !n)
  return (
    <section className="rs-planner rs-script" aria-label="分镜脚本">
      <header>
        <strong>{candidates ? '分镜初稿' : '分镜脚本'}</strong>
        <small>
          {g.rows.length} 镜{ids.length ? ' · ' + ids.length + ' 张参考' : ''}
        </small>
        {history ? (
          <button className="rs-end" onClick={() => open(!review)} aria-expanded={review}>
            {review ? '收起' : '回看'}
          </button>
        ) : (
          <span className="rs-end">{pending ? '出图中' : candidates ? '待选片' : '待确认'}</span>
        )}
      </header>
      {review && (
        <>
          <details className="rs-site">
            <summary>角色与现场条件</summary>
            <p>{g.subject}</p>
          </details>
          {g.rows.map((s, i) => {
            const name = s.title.replace(/^\d+\s*[·.、-]\s*/, '') || '新增镜头'
            const active = expanded === s.id
            const first = s.pick_revisions?.[0]
            const image = chosen(s)
            return (
              <div key={s.id} className="rs-cue">
                <button
                  className="rs-line"
                  aria-label={'查看第 ' + (i + 1) + ' 镜 ' + name}
                  aria-expanded={active}
                  onClick={() => show(active ? '' : s.id)}
                >
                  <span className="rs-index">{numberLabel(i)}</span>
                  <span className="rs-caption">
                    <b>{name}</b>
                    <small>
                      {[s.framing, s.aspect, s.focal_mm && s.focal_mm + 'mm'].filter(Boolean).join(' · ')}
                    </small>
                    {!active && <span>{s.beat}</span>}
                  </span>
                  {image ? (
                    <span className="rs-mini">
                      <Photo pic={image} key={image.source} />
                      <span>{s.pictures.length} 张</span>
                    </span>
                  ) : (
                    first && (
                      <span className="rs-mini">
                        {thumbs[first] ? (
                          <img src={thumbs[first]} alt={'第 ' + (i + 1) + ' 镜参考'} />
                        ) : (
                          <ImageOff size={15} />
                        )}
                        {s.pick_revisions!.length > 1 && <span>+{s.pick_revisions!.length - 1}</span>}
                      </span>
                    )
                  )}
                  <ChevronDown size={14} />
                </button>
                {active && (
                  <div className="rs-shot-body">
                    <div className="rs-bar">
                      <span>{[s.method, s.mood, s.story].filter(Boolean).join(' · ')}</span>
                      {!locked && !pending && (
                        <button className="rs-end" onClick={() => edit(s.id)}>
                          <Pencil size={13} />
                          修改这镜
                        </button>
                      )}
                    </div>
                    <p>{s.beat}</p>
                    {first && <small>动作与构图参考</small>}
                    {first && (
                      <div className="rs-refs">
                        {s.pick_revisions!.map((id, k) => {
                          const n = nodes[ids.indexOf(id)]
                          return (
                            <button
                              key={id}
                              disabled={!n}
                              title="在画布定位"
                              onClick={() => n && room.current?.host.focus?.([n.id], true)}
                            >
                              {thumbs[id] && <img src={thumbs[id]} alt="" />}
                              {n ? '图 ' + s.pick_numbers?.[k] : '已变更'}
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {s.inspiration && <p className="rs-ref-note">{s.inspiration}</p>}
                    <dl>
                      {[
                        ['机位', [compositionLabel(s), s.camera].filter(Boolean).join(' · ')],
                        ['现场', s.practical],
                        ['后期', s.post],
                        ['光影设想', s.light],
                      ].map(
                        ([k, v]) =>
                          v && (
                            <div key={k}>
                              <dt>{k}</dt>
                              <dd>{v}</dd>
                            </div>
                          ),
                      )}
                    </dl>
                  </div>
                )}
              </div>
            )
          })}
          {restore && !locked && !pending && <button onClick={restore}>恢复移除的镜头</button>}
          {archive && <button onClick={archive}>查看旧版选片记录</button>}
          {!locked && (
            <>
              {unavailable ? (
                <p role="alert">部分调研图已移除，仍可核对脚本与提示词。</p>
              ) : !ready(g) ? (
                <p role="alert">请展开核对待补镜头。</p>
              ) : null}
              <footer>
                <small>
                  {candidates
                    ? '先选初稿。可直接收录，也可选几镜继续试摆。'
                    : '点开单镜看动作与构图。初稿每镜 4 张，选片后再决定是否试摆白模。'}
                </small>
                {candidates && (
                  <button className="rs-primary" disabled={!!pending} onClick={() => pick(true)}>
                    挑选分镜初稿
                  </button>
                )}
                <Generation {...panel} storyboard locked={locked || !ready(g) || picking} />
              </footer>
              {picking && <CandidateReview {...panel} close={() => pick(false)} />}
            </>
          )}
        </>
      )}
    </section>
  )
}
