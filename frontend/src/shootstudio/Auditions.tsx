import { ReviewNote } from './ReviewNote.tsx'
import { mention, type Reference } from './research.ts'
import { ReferenceCompare } from './Research.tsx'
import {
  intentStudio,
  childStudio,
  photographer,
  reviewStudio,
  researchStudio,
  poseStudio,
  version as studioVersion,
} from '../shootbinding/version.ts'
import { useContext, useEffect, useState, useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { shownRun, useAgentRuns } from '../creative-canvas/editor/agentRuns.ts'
import { GalleryHorizontalEnd } from 'lucide-react'
import { read } from '../creative-canvas/editor/api.ts'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { type WireOp, applyOps } from '../creative-scene/state/apply.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { snapshot } from '../shootdemo/data.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { ReviewDialog } from '../shootroom/Proof.tsx'
import { RoomContext } from '../shootroom/host.ts'
import { completed, numberLabel, shortName } from '../shootroom/takes.ts'
import { ProofCell, PoseReferences } from './PoseReferences.tsx'
import { useNearViewport } from '../creative-canvas/editor/MediaView.tsx'
import { roomRecord } from '../shootroom/records.ts'

type Signal = {
  id: string
  base: string
  near_neutral: boolean
  hip_left_pct?: number
  support?: 'free'
  span_cm: number
  shoulder_hip_deg: number
  knees: number[]
  elbows?: number[]
  difference?: { similar: boolean; lower_cm: number }
}
type Audition = {
  directions?: import('./direction.ts').ShotDirection[]
  review?: string
  sheet?: string
  ink?: string
  study: string
  document: string
  revision: number
  operations: WireOp[]
  markers: string[]
  options: {
    shot: number
    options: { option: number; name: string; figures: Signal[]; warnings: string[]; adaptation?: string }[]
  }[]
}
export type Loaded = Audition & {
  base: SceneDocument
  doc: SceneDocument
  picks?: number[]
  committed?: string[]
}
async function transientPreview(
  canvas: string,
  block: AgentBlock,
  records: AgentBlock[],
  signal: AbortSignal,
): Promise<Loaded> {
  const q = new URLSearchParams({ canvas, run: block.run_id, block: block.id })
  const trial = await read<Audition>('/' + studioVersion + '/auditions?' + q, signal)
  const base = await snapshot(trial.document, String(trial.revision))
  // Work on a copy. Never expose its cameras or temporary markers as editable shots.
  signal.throwIfAborted()
  const state = applyOps({ scene: structuredClone(base.scene), title: base.title }, trial.operations)
  const doc = await prepareAttached({ ...base, scene: state.scene })
  let chosen: Pick<Loaded, 'picks' | 'committed'> = {}
  for (const r of records) {
    signal.throwIfAborted()
    try {
      const rec = await roomRecord(r)
      const args = rec.arguments as { design?: unknown; design_json: string }
      const data = (args.design ?? JSON.parse(args.design_json)) as {
        study: string
        picks: number[]
      }
      if (data.study !== trial.study) continue
      const rows = JSON.parse(rec.result ?? '{}') as { shots: { marker: { id: string } }[] }
      chosen = { picks: data.picks, committed: rows.shots.map((s) => s.marker.id) }
      break
    } catch {
      /* The transient set is still useful without a later write. */
    }
  }
  return { ...trial, base, doc, ...chosen }
}

export function Auditions(props: ResultProps) {
  const trials = completed(props.blocks, ['audition_poses'])
  const refs = poseStudio ? completed(props.blocks, ['preview_poses']) : []
  const references = refs.map((b) => <PoseReferences key={b.id} canvas={props.canvas.id} block={b} />)
  if (!trials.length) return refs.length ? <>{references}</> : null
  // A streamed turn initially has no trial element. Mount the viewport
  // observer with its target, not with the first text or reference block.
  return <TrialPanel {...props} trials={trials} references={references} />
}

function TrialPanel({
  blocks,
  canvas,
  conversation,
  request,
  readOnly,
  running,
  latest,
  trials,
  references,
}: ResultProps & {
  trials: AgentBlock[]
  references: React.ReactNode
}) {
  const [ink, silhouette] = useState(false)
  const [reference, compare] = useState<Reference>()
  const { ref, near } = useNearViewport<HTMLDivElement>()
  const [active, show] = useState('')
  const [ready, loaded] = useState<{ id: string; result: Loaded } | undefined>()
  const [failure, error] = useState('')
  const [attempt, retry] = useState(0)
  const [slot, select] = useState(0)
  const [comment, edit] = useState<Record<string, string>>({})
  const room = useContext(RoomContext)
  const entry = active
    ? trials.find((b) => b.id === active)
    : poseStudio && (near || (photographer && latest)) && (reviewStudio || !running)
      ? trials.at(-1)
      : undefined
  const key = canvas.id + '/' + (entry?.id ?? '')
  const data = ready?.id === key ? ready.result : undefined
  // A photographer often chooses a trial in a later turn. Only consult
  // visible turns of this conversation, then match the exact study ID.
  const writes = useAgentRuns(
    useShallow((state) => {
      if (!entry) return []
      if (!poseStudio || !conversation) return completed(blocks, ['compose_shots'])
      return Object.keys(state.runs).flatMap((id) => {
        const view = shownRun(state, id)
        return view && !view.outdated && view.run.conversation_id === conversation
          ? completed(view.blocks, ['compose_shots'])
          : []
      })
    }),
  )
  const reviews = useAgentRuns(
    useShallow((state) => {
      if (!childStudio || !entry || !conversation) return []
      return Object.keys(state.runs).flatMap((id) => {
        const view = shownRun(state, id)
        return view && !view.outdated && view.run.conversation_id === conversation
          ? completed(view.blocks, ['delegate_task'])
          : []
      })
    }),
  )
  const writeIDs = writes.map((v) => v.id).join('/')
  useEffect(() => {
    if (!entry) return
    const controller = new AbortController()
    const { signal } = controller
    error('')
    const timer = window.setTimeout(() => {
      controller.abort()
      error('读取试摆超时')
    }, 20000)
    void transientPreview(canvas.id, entry, writes, signal)
      .then((result) => {
        if (!signal.aborted) {
          loaded({ id: key, result })
          select(
            Math.max(
              0,
              result.options.findIndex((x) => x.options.length > 1),
            ),
          )
        }
      })
      .catch(() => {
        if (!signal.aborted) error('无法读取试摆，请检查原场景和角色卡。')
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // The durable block IDs identify immutable tool responses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas.id, key, writeIDs, attempt])
  if (photographer)
    return (
      <div ref={ref}>
        {reviewStudio && trials.length > 1 && (
          <nav className="sd-versions" aria-label="试摆版本">
            {trials.map((t, i) => (
              <button
                type="button"
                key={t.id}
                aria-pressed={t.id === entry?.id}
                onClick={() => show(i === trials.length - 1 ? '' : t.id)}
              >
                {i === 0 ? '原稿' : '修订 ' + i}
              </button>
            ))}
          </nav>
        )}
        {data ? (
          <Choices
            key={data.study}
            data={data}
            imageRefs={
              intentStudio
                ? request?.flatMap((x) => (x.type === 'content_ref' && x.ref_id ? [x.ref_id] : []))
                : undefined
            }
            readOnly={!!readOnly || (!reviewStudio && !!running)}
            blocks={childStudio && conversation ? reviews : blocks}
            canRecheck={childStudio && entry?.id === trials.at(-1)?.id}
            running={running}
          />
        ) : failure ? (
          <div className="pc-retry" role="alert">
            {failure}
            <button type="button" onClick={() => retry((n) => n + 1)}>
              重新加载试摆
            </button>
          </div>
        ) : (
          (reviewStudio || !running) && <span role="status">正在读取白模试摆…</span>
        )}
      </div>
    )
  const current = data?.options[slot]
  const prior = data?.options.slice(0, slot).reduce((n, s) => n + s.options.length, 0) ?? 0
  const noteKey = key + '/' + slot
  function pickOption(i: number) {
    if (!data || !current || running || readOnly) return
    const choice = current.options[i]
    const note = comment[noteKey]?.trim()
    const marker = data.committed?.[slot]
    show('')
    room.current?.follow(
      [
        '选用第 ' + current.shot + ' 镜的第 ' + choice.option + ' 个动作「' + choice.name + '」。',
        '试摆 ' + data.study + '，场景 ' + data.document + '，试摆时修订 ' + data.revision + '。',
        marker
          ? '已写入的标记为 ' + marker + '，只基于该镜另做动作备选，保留原版。'
          : data.options.length > 1
            ? '先记下这镜选择。其他镜未确认前先不写入。'
            : '核对场景和造型未变后，用这次试摆的选择写入一镜并回看，不另建场景。',
        note || '',
        '遇到手改或换版先确认，不生图。',
      ]
        .filter(Boolean)
        .join('\n'),
      'shoot-previs',
      false,
    )
  }
  function discuss() {
    if (!data || !current) return
    const marker = data.committed?.[slot]
    const note = comment[noteKey]?.trim()
    const text = [
      reference?.node &&
      !canvas.nodes.some((n) => n.id === reference.node && n.data.content_revision_id === reference.key)
        ? '画布参考已经换版，先确认。'
        : mention(reference),
      '关于上次试摆的第 ' +
        current.shot +
        ' 镜（试摆 ' +
        data.study +
        '，场景 ' +
        data.document +
        (marker ? '，已选标记 ' + marker : '') +
        '）。',
      note || '请一起比较这几种动作的动机和轮廓，先不要修改场景。',
    ]
      .filter(Boolean)
      .join('\n')
    show('')
    room.current?.brief('compose', undefined, text)
  }
  return (
    <div ref={ref} className="ss-studies">
      {references}
      <button
        type="button"
        className={poseStudio ? 'gesture-contact' : ''}
        onClick={() => {
          select(0)
          silhouette(false)
          compare(undefined)
          show(trials.at(-1)!.id)
        }}
      >
        {poseStudio && data?.sheet && (
          <img alt="临时试摆联系表" src={'data:image/png;base64,' + data.sheet} />
        )}
        <span>
          <GalleryHorizontalEnd size={15} /> 同机位试摆对照
        </span>
      </button>
      {active && entry && (
        <ReviewDialog label="试摆对照" close={() => show('')}>
          <div className="ss-trials">
            {trials.length > 1 && (
              <select aria-label="试摆轮次" value={active} onChange={(e) => show(e.target.value)}>
                {trials.map((v, i) => (
                  <option key={v.id} value={v.id}>
                    第 {i + 1} 次试摆
                  </option>
                ))}
              </select>
            )}
            {failure ? (
              <p role="alert">{failure}</p>
            ) : !data || !current ? (
              <p>正在按原机位还原候选…</p>
            ) : (
              <>
                <div className="ss-trial-head">
                  <nav>
                    {data.options.map((g, i) => (
                      <button key={i} aria-pressed={i === slot} onClick={() => select(i)}>
                        {numberLabel(i)}　{shortName(g.options[0].name)}
                      </button>
                    ))}
                  </nav>
                  {poseStudio && data.ink ? (
                    <nav className="gesture-view">
                      <button aria-pressed={!ink} onClick={() => silhouette(false)}>
                        现场白模
                      </button>
                      <button aria-pressed={ink} onClick={() => silhouette(true)}>
                        剪影
                      </button>
                    </nav>
                  ) : (
                    <small>临时比较 · 不占成片镜数</small>
                  )}
                </div>
                {researchStudio && (
                  <ReferenceCompare
                    canvas={canvas}
                    conversation={conversation}
                    selected={reference}
                    onChange={compare}
                  />
                )}
                <div className="ss-trial-grid">
                  {current.options.map((o, i) => {
                    const picked = data.picks?.[slot] === o.option
                    return (
                      <figure key={data.markers[prior + i]}>
                        {ink && data.ink ? (
                          <ProofCell png={data.ink} index={prior + i} total={data.markers.length} />
                        ) : (
                          <Preview doc={data.doc} id={data.markers[prior + i]} variant={key} />
                        )}
                        <figcaption>
                          <b>
                            {String.fromCharCode(65 + i)}　{shortName(o.name)}
                          </b>
                          {picked ? (
                            <span>已写入</span>
                          ) : (
                            poseStudio &&
                            !readOnly &&
                            !running && (
                              <span className="gesture-action">
                                <button type="button" onClick={() => pickOption(i)}>
                                  引用此版
                                </button>
                              </span>
                            )
                          )}
                        </figcaption>
                        <details open={!poseStudio}>
                          <summary>动作细节</summary>
                          {researchStudio && o.adaptation && <p>{o.adaptation}</p>}
                          {o.figures.map((f, j) => (
                            <div key={j}>
                              <p>
                                {f.base ?? '自摆'}　·　脚距 {f.span_cm} cm　·　肩胯夹角 {f.shoulder_hip_deg}°
                              </p>
                              <p>
                                {f.support === 'free' ? (
                                  '自由支撑 · 核对合成或支撑方式'
                                ) : f.hip_left_pct !== undefined ? (
                                  <span title="髋在双脚连线上的投影，不能用于测量足底压力">
                                    髋位{' '}
                                    {f.hip_left_pct === 50
                                      ? '居中'
                                      : f.hip_left_pct > 50
                                        ? '偏左脚'
                                        : '偏右脚'}
                                  </span>
                                ) : null}
                                　·　屈膝 左 {f.knees[0]}° / 右 {f.knees[1]}°
                              </p>
                              {f.elbows && (
                                <p>
                                  屈肘　左 {f.elbows[0]}° / 右 {f.elbows[1]}°
                                </p>
                              )}
                              {f.near_neutral ? (
                                <small>轮廓接近自然站立</small>
                              ) : f.difference?.similar ? (
                                <small>与上一动作近似</small>
                              ) : null}
                            </div>
                          ))}
                        </details>
                        {!!o.warnings.length && (
                          <details>
                            <summary>{o.warnings.length} 处拍摄提醒</summary>
                            {o.warnings.map((v, j) => (
                              <p key={j}>{v}</p>
                            ))}
                          </details>
                        )}
                      </figure>
                    )
                  })}
                </div>
                {!readOnly && !running && (
                  <div className="ss-comment">
                    <textarea
                      rows={2}
                      aria-label="试摆意见"
                      placeholder="想保留哪一版的哪些动作？"
                      value={comment[noteKey] ?? ''}
                      onChange={(e) => edit({ ...comment, [noteKey]: e.target.value })}
                    />
                    <button className="sr-accent" onClick={discuss}>
                      带到对话
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </ReviewDialog>
      )}
    </div>
  )
}

export function Choices({
  data,
  imageRefs,
  readOnly,
  blocks = [],
  canRecheck,
  running,
}: {
  data: Loaded
  imageRefs?: string[]
  readOnly: boolean
  blocks?: AgentBlock[]
  canRecheck?: boolean
  running?: boolean
}) {
  const room = useContext(RoomContext)
  const cacheKey = 'shoot23.' + data.doc.id + '.' + data.study
  const hint = useCallback((): { markers?: string[]; picks?: number[] } => {
    try {
      return JSON.parse(localStorage.getItem(cacheKey) ?? '{}') ?? {}
    } catch {
      return {}
    }
  }, [cacheKey])
  const [saved, refresh] = useState(hint)
  useEffect(() => {
    const update = () => refresh(hint())
    window.addEventListener('shoot23-saved', update)
    return () => window.removeEventListener('shoot23-saved', update)
  }, [hint])
  const written = data.committed ?? saved.markers
  const [choice, choose] = useState<number>()
  const groups: string[][] = []
  let start = 0
  for (const row of data.options) {
    groups.push(data.markers.slice(start, start + row.options.length))
    start += row.options.length
  }
  const multi = groups.length > 1
  const defaultChoice = reviewStudio && !multi && data.markers.length > 1 && !written ? -1 : 0
  const selected =
    choice ?? (reviewStudio && data.picks?.[0] ? data.picks[0] - 1 : saved.picks?.[0]) ?? defaultChoice
  const i = Math.min(selected, data.markers.length - 1)
  const names = data.options.flatMap((o) =>
    o.options.map((v) =>
      reviewStudio ? v.name.replace(/^(?:[A-D]|\d{1,2})\s*[｜|·、.：:]\s*/, '') || v.name : v.name,
    ),
  )
  function launch(slot: number, direct = false) {
    if (readOnly || !data.markers[slot]) return
    const source = {
      doc: data.doc,
      marker: data.markers[slot],
      trial: { base: data.base, groups, study: data.study },
    }
    const references: Record<string, import('../shootset/group.ts').Picture> = {}
    if (imageRefs?.length)
      groups.forEach((group, index) => {
        const n = data.directions?.[index]?.pick_numbers?.[0]
        const revision = n && imageRefs[n - 1]
        if (
          !revision ||
          !room.current?.host.canvas.nodes.some((node) => node.data.content_revision_id === revision)
        )
          return
        for (const marker of group)
          references[marker] = { source: revision, label: '图 ' + n, revision: 1, origin: '脚本参考' }
      })
    room.current?.camera?.({ source, direct, references })
  }
  return (
    <section className="pc-choices" aria-label="白模试摆">
      <header>
        白模试摆{' '}
        <span>
          {multi ? groups.length + ' 镜 · ' : ''}
          {data.markers.length} 个动作
        </span>
      </header>
      <div className={multi ? 'pc-grid pc-multi' : 'pc-grid'}>
        {data.markers.map((id, n) => {
          const row = groups.findIndex((g) => g.includes(id))
          const letter = String.fromCharCode(65 + groups[row].indexOf(id))
          const [title, ...detail] = names[n].split(/\s+·\s+/)
          const direction = multi ? data.directions?.[row] : undefined
          return (
            <button
              key={id}
              aria-label={(multi ? row + 1 + ' · ' : '') + letter + ' ' + names[n]}
              aria-pressed={i === n}
              onClick={() => choose(n)}
              onDoubleClick={() => {
                if (written) {
                  const node = room.current?.host.canvas.nodes.find(
                    (v) => v.data.document_id === data.document,
                  )
                  if (node) room.current?.inspect?.(node, written[row])
                } else launch(n)
              }}
            >
              <Preview
                doc={data.doc}
                id={id}
                variant={data.study}
                fallback={
                  data.sheet && (
                    <ProofCell
                      png={data.sheet}
                      index={n}
                      total={data.markers.length}
                      label={'白模动作 ' + letter}
                    />
                  )
                }
              />
              <span title={names[n]}>
                <b>
                  {multi ? row + 1 + ' · ' : ''}
                  {letter}
                </b>
                {title}
                {direction ? (
                  <small>
                    {direction.story || '独立'} · {direction.aspect}
                  </small>
                ) : (
                  detail.length > 0 && <small>{detail.join(' · ')}</small>
                )}
              </span>
            </button>
          )
        })}
      </div>
      {reviewStudio && (
        <ReviewNote
          study={data.study}
          mode={data.review}
          onRecheck={
            canRecheck && !written && !readOnly && !running
              ? () =>
                  room.current?.follow(
                    '只补审这组白模，不重新试摆。\n试摆编号 ' + data.study,
                    'shoot-recheck',
                    true,
                  )
              : undefined
          }
          running={running}
          blocks={blocks}
          warnings={data.options.flatMap((s) => s.options.map((o) => o.warnings))}
          labels={data.options.flatMap((s, i) =>
            s.options.map(
              (_, j) =>
                (multi ? i + 1 + ' · ' : '') +
                String.fromCharCode(65 + j) +
                ' ' +
                names[data.markers.indexOf(groups[i][j])],
            ),
          )}
        />
      )}
      {!readOnly && (
        <footer>
          {written ? (
            <button
              className="pc-use"
              onClick={() => {
                const node = room.current?.host.canvas.nodes.find((n) => n.data.document_id === data.document)
                if (node)
                  room.current?.inspect?.(node, written[groups.findIndex((g) => g.includes(data.markers[i]))])
              }}
            >
              打开已保存分镜
            </button>
          ) : (
            <>
              {intentStudio ? (
                <>
                  <small>可手调姿态和机位，保存后可请助手改动作或讨论布光。</small>
                  <button className="pc-use" disabled={!!running} onClick={() => launch(Math.max(0, i))}>
                    打开分镜预演
                  </button>
                </>
              ) : i < 0 ? (
                <small>点选一张白模，调整或采用</small>
              ) : (
                <>
                  {!multi && <button onClick={() => launch(i)}>调整</button>}
                  <button className="pc-use" onClick={() => launch(i, !multi)}>
                    {multi
                      ? '选择并调整'
                      : reviewStudio && data.markers.length > 1
                        ? '采用 ' + String.fromCharCode(65 + i) + ' 版'
                        : '采用这一版'}
                  </button>
                </>
              )}
            </>
          )}
        </footer>
      )}
    </section>
  )
}
