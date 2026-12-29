import { StudyConversation, TrackReview } from './scope.ts'
import { useState, useContext, useEffect, useRef } from 'react'
import { ChevronDown, Pencil, ImageOff } from 'lucide-react'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { RoomContext } from '../shootroom/host.ts'
import { numberLabel } from './choices.ts'
import { unfinished, recovery } from './jobState.ts'
import { useGeneration } from './useGeneration.tsx'
import { CandidateReview } from './CandidateReview.tsx'
import { chosen, ready } from './group.ts'
import { Photo } from './Picker.tsx'
import type { PanelProps } from './Planner.tsx'
import { compositionLabel } from './optics.ts'

import { artStudio } from '../shootbinding/version.ts'
import { ArtDesk } from './ArtDesk.tsx'
import './compact.css'

export function Script({
  g,
  canvas,
  checkpoint,
  update,
  storage,
  locked,
  edit,
  archive,
  restore,
  history,
  sentAt,
}: PanelProps & {
  edit: (id: string) => void
  archive?: () => void
  restore?: () => void
  history?: boolean
  sentAt?: string
}) {
  const room = useContext(RoomContext)
  const [picking, pick] = useState(false)
  const candidates = g.rows.some((s) => s.pictures.length)
  const pending = g.jobs?.some((j) => !j.done)
  const snapshot = canvas ?? room.current?.host.canvas
  const panel = {
    g,
    canvas: snapshot,
    checkpoint,
    storage,
    update: (draft: PanelProps['g']) => update({ ...draft, stage: 'plan' }),
    locked,
  }
  const [expanded, show] = useState('')

  const [reopened, open] = useState(false)
  const outstanding = unfinished(g)
  const statuses = outstanding.map((j) => recovery(j, snapshot?.nodes))
  const repairs = statuses.filter((s) => s.action === 'rebuild').length
  const retries = statuses.filter((s) => s.action === 'retry').length
  const failures = repairs + retries
  const unresolved = [retries && retries + ' 镜待重试', repairs && repairs + ' 镜待重建']
    .filter(Boolean)
    .join(' · ')
  const generation = useGeneration({ ...panel, storyboard: true })
  const review = !history || reopened || !!pending || !!outstanding.length || picking
  const canPick = candidates || artStudio
  const ongoing =
    !!g.jobs?.length &&
    candidates &&
    (!g.plan ||
      g.rows.some(
        (row) => g.filed?.[row.id]?.source !== row.chosen || g.filed?.[row.id]?.revision !== row.revision,
      ))
  const next = ongoing ? '继续选片' : artStudio ? '核对分镜' : '挑选分镜初稿'
  const card = useRef<HTMLElement>(null)
  const conversation = useContext(StudyConversation)
  const track = useContext(TrackReview)
  const resume = !!history && !locked && !generation.busy && (ongoing || outstanding.length > 0)
  const openPicker = canPick && ready(g)
  useEffect(() => {
    if (!track || !conversation || !sentAt || !resume) return
    const link = {
      key: storage,
      at: sentAt,
      conversation,
      message: [openPicker ? '继续选片' : '查看分镜初稿', unresolved].filter(Boolean).join(' · '),
      resume: () => {
        open(true)
        if (openPicker) pick(true)
        else card.current?.scrollIntoView({ block: 'center' })
      },
    }
    track((list) => [...list, link])
    return () => track((list) => list.filter((l) => l !== link))
  }, [track, conversation, sentAt, resume, storage, openPicker, unresolved])
  const pickerPanel = { ...panel, locked: locked || generation.busy, notice: generation.notice, pending }
  const ids = [...new Set(g.rows.flatMap((r) => r.pick_revisions ?? []))]
  const nodes = ids.map((id) =>
    room.current?.host.canvas.nodes.find(
      (n) => n.data.content_revision_id === id && n.content?.kind === 'image',
    ),
  )
  const thumbs = useThumbnails(nodes.map((n) => n?.content))
  const unavailable = nodes.some((n) => !n)
  return (
    <section
      ref={card}
      className={'rs-planner rs-script' + (artStudio ? ' rs-art' : '')}
      aria-label="分镜脚本"
    >
      <header>
        <strong>{!artStudio && candidates ? '分镜初稿' : '分镜脚本'}</strong>
        <small>
          {g.rows.length} 镜{ids.length ? ' · ' + ids.length + ' 张参考' : ''}
        </small>
        {!!failures && <small className="rs-count">{unresolved}</small>}
        {history && !review && ongoing && !locked && (
          <button
            className="rs-resume"
            onClick={() => {
              open(true)
              pick(true)
            }}
          >
            继续选片
          </button>
        )}
        {history && !pending && !outstanding.length ? (
          <button className="rs-end" onClick={() => open(!review)} aria-expanded={review}>
            {review ? '收起' : ongoing ? '展开脚本' : '回看'}
          </button>
        ) : (
          !failures && (
            <span className="rs-end">
              {pending || statuses.some((s) => s.busy)
                ? '出图中'
                : outstanding.length
                  ? '待核对'
                  : ongoing
                    ? '待选片'
                    : artStudio
                      ? '待核对'
                      : candidates
                        ? '待选片'
                        : '待确认'}
            </span>
          )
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
            const selected = chosen(s)
            const image = !artStudio || selected?.revision === s.revision ? selected : undefined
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
                      <span>
                        {artStudio
                          ? image.origin === '画布参考'
                            ? '参考'
                            : '初稿'
                          : s.pictures.length + ' 张'}
                      </span>
                    </span>
                  ) : (
                    first && (
                      <span className="rs-mini">
                        {thumbs[first] ? (
                          <img src={thumbs[first]} alt={'第 ' + (i + 1) + ' 镜参考'} />
                        ) : (
                          <ImageOff size={15} />
                        )}
                        {artStudio ? (
                          <span>参考</span>
                        ) : (
                          s.pick_revisions!.length > 1 && <span>+{s.pick_revisions!.length - 1}</span>
                        )}
                      </span>
                    )
                  )}
                  <ChevronDown size={14} />
                </button>
                {generation.notice(s)}
                {active && (
                  <div className="rs-shot-body">
                    <div className="rs-bar">
                      <span>{[s.method, s.mood, s.story].filter(Boolean).join(' · ')}</span>
                      {!locked && !pending && !generation.busy && (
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
          {restore && !locked && !pending && !generation.busy && (
            <button onClick={restore}>恢复移除的镜头</button>
          )}
          {archive && !generation.busy && <button onClick={archive}>查看旧版选片记录</button>}
          {!locked && (
            <>
              {unavailable ? (
                <p role="alert">部分调研图已移除，仍可核对脚本与提示词。</p>
              ) : !ready(g) ? (
                <p role="alert">请展开核对待补镜头。</p>
              ) : null}
              <footer>
                <small>
                  {outstanding.length
                    ? failures
                      ? (candidates ? '可以先挑已有图片。' : '') + '沿用上次参数，点击即按次计费。'
                      : '可先挑已有图片。查询原任务不会重新生成。'
                    : artStudio
                      ? '点开单镜可修改。已有参考可直接收录，也可以先试机位。'
                      : candidates
                        ? '先选初稿。可直接收录，也可选几镜继续试摆。'
                        : '点开单镜看动作与构图。初稿每镜 4 张，选片后再决定是否试摆白模。'}
                </small>
                {canPick && (
                  <button
                    className="rs-primary"
                    disabled={generation.busy || !ready(g)}
                    onClick={() => pick(true)}
                  >
                    {next}
                  </button>
                )}
                {generation.controls}
              </footer>
              {picking &&
                (artStudio ? (
                  <ArtDesk {...pickerPanel} initial={expanded} edit={edit} close={() => pick(false)} />
                ) : (
                  <CandidateReview {...pickerPanel} close={() => pick(false)} />
                ))}
            </>
          )}
        </>
      )}
    </section>
  )
}
