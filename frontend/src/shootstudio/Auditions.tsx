import { mention, type Reference } from './research.ts'
import { ReferenceCompare } from './Research.tsx'
import { researchStudio, poseStudio, version as studioVersion } from '../shootbinding/version.ts'
import { useContext, useEffect, useState } from 'react'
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
type Loaded = Audition & { doc: SceneDocument; picks?: number[]; committed?: string[] }
async function transientPreview(canvas: string, block: AgentBlock, records: AgentBlock[]): Promise<Loaded> {
  const q = new URLSearchParams({ canvas, run: block.run_id, block: block.id })
  const trial = await read<Audition>('/' + studioVersion + '/auditions?' + q)
  const base = await snapshot(trial.document, String(trial.revision))
  // Work on a copy. Never expose its cameras or temporary markers as editable shots.
  const state = applyOps({ scene: structuredClone(base.scene), title: base.title }, trial.operations)
  const doc = await prepareAttached({ ...base, scene: state.scene })
  let chosen: Pick<Loaded, 'picks' | 'committed'> = {}
  for (const r of records) {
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
  return { ...trial, doc, ...chosen }
}

export function Auditions({ blocks, canvas, conversation, readOnly, running }: ResultProps) {
  const trials = completed(blocks, ['audition_poses'])
  const [ink, silhouette] = useState(false)
  const [reference, compare] = useState<Reference>()
  const { ref, near } = useNearViewport<HTMLDivElement>()
  const [active, show] = useState('')
  const [ready, loaded] = useState<{ id: string; result: Loaded } | undefined>()
  const [failure, error] = useState('')
  const [slot, select] = useState(0)
  const [comment, edit] = useState<Record<string, string>>({})
  const room = useContext(RoomContext)
  const entry = active
    ? trials.find((b) => b.id === active)
    : poseStudio && near && !running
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
  const writeIDs = writes.map((v) => v.id).join('/')
  useEffect(() => {
    if (!entry) return
    let alive = true
    error('')
    void transientPreview(canvas.id, entry, writes)
      .then((result) => {
        if (alive) {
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
        if (alive) error('候选预演暂时不可用，请检查来源场景与修订。')
      })
    return () => {
      alive = false
    }
    // The durable block IDs identify immutable tool responses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas.id, key, writeIDs])
  const refs = poseStudio ? completed(blocks, ['preview_poses']) : []
  const references = refs.map((b) => <PoseReferences key={b.id} canvas={canvas.id} block={b} />)
  if (!trials.length) return refs.length ? <>{references}</> : null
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
