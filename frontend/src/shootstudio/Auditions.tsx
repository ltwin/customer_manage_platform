import { version as studioVersion } from '../shootbinding/version.ts'
import { useContext, useEffect, useState } from 'react'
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
import { roomRecord } from '../shootroom/records.ts'

type Signal = {
  id: string
  base: string
  near_neutral: boolean
  hip_left_pct: number
  span_cm: number
  shoulder_hip_deg: number
  knees: number[]
  difference?: { similar: boolean; lower_cm: number }
}
type Audition = {
  study: string
  document: string
  revision: number
  operations: WireOp[]
  markers: string[]
  options: {
    shot: number
    options: { option: number; name: string; figures: Signal[]; warnings: string[] }[]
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
    } catch {
      /* The transient set is still useful without a later write. */
    }
  }
  return { ...trial, doc, ...chosen }
}

export function Auditions({ blocks, canvas, readOnly, running }: ResultProps) {
  const trials = completed(blocks, ['audition_poses'])
  const [active, show] = useState('')
  const [ready, loaded] = useState<{ id: string; result: Loaded } | undefined>()
  const [failure, error] = useState('')
  const [slot, select] = useState(0)
  const [comment, edit] = useState<Record<string, string>>({})
  const room = useContext(RoomContext)
  const entry = trials.find((b) => b.id === active)
  const key = canvas.id + '/' + active
  const data = ready?.id === key ? ready.result : undefined
  const writes = completed(blocks, ['compose_shots'])
  const writeIDs = writes.map((v) => v.id).join('/')
  useEffect(() => {
    if (!entry || !active) return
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
  if (!trials.length) return null
  const current = data?.options[slot]
  const prior = data?.options.slice(0, slot).reduce((n, s) => n + s.options.length, 0) ?? 0
  const noteKey = key + '/' + slot
  function discuss() {
    if (!data || !current) return
    const marker = data.committed?.[slot]
    const note = comment[noteKey]?.trim()
    const text = [
      '关于上次试摆的第 ' +
        current.shot +
        ' 镜（试摆 ' +
        data.study +
        '，场景 ' +
        data.document +
        (marker ? '，已选标记 ' + marker : '') +
        '）。',
      note || '请一起比较这几种动作的动机和轮廓，先不要修改场景。',
    ].join('\n')
    show('')
    room.current?.brief('compose', undefined, text)
  }
  return (
    <div className="ss-studies">
      <button type="button" onClick={() => show(trials.at(-1)!.id)}>
        <GalleryHorizontalEnd size={15} />
        同机位试摆对照
      </button>
      {entry && (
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
                  <small>临时比较 · 不占成片镜数</small>
                </div>
                <div className="ss-trial-grid">
                  {current.options.map((o, i) => {
                    const picked = data.picks?.[slot] === o.option
                    return (
                      <figure key={data.markers[prior + i]}>
                        <Preview doc={data.doc} id={data.markers[prior + i]} variant={key} />
                        <figcaption>
                          <b>
                            {String.fromCharCode(65 + i)}　{shortName(o.name)}
                          </b>
                          {picked && <span>已写入</span>}
                        </figcaption>
                        {o.figures.map((f, j) => (
                          <div key={j}>
                            <p>
                              {f.base ?? '自摆'}　·　脚距 {f.span_cm} cm　·　肩胯夹角 {f.shoulder_hip_deg}°
                            </p>
                            <p title="髋在双脚连线上的投影，不能用于测量足底压力">
                              髋位{' '}
                              {f.hip_left_pct === 50 ? '居中' : f.hip_left_pct > 50 ? '偏左脚' : '偏右脚'}
                              　·　屈膝 左 {f.knees[0]}° / 右 {f.knees[1]}°
                            </p>
                            {f.near_neutral ? (
                              <small>轮廓接近自然站立</small>
                            ) : f.difference?.similar ? (
                              <small>与上一动作近似</small>
                            ) : null}
                          </div>
                        ))}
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
