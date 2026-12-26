import { photographer } from '../shootbinding/version.ts'
import { useState, useMemo, useEffect, useContext } from 'react'
import { ChevronLeft, ChevronRight, Layers } from 'lucide-react'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker } from '../shootdemo/data.ts'
import { Tools } from '../shootdirector/studioTools.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { takeKey, actionName, type Stack, type Take, type TakeAction, latest, labelOf } from './takes.ts'
import { ReviewDialog, ProofImage, type Loader } from './Proof.tsx'
import { referencePose } from './poseStudy.ts'
import { ShotCheck } from './ShotCheck.tsx'

function BaseImage({ doc, focus }: { doc?: SceneDocument; focus: Take }) {
  const [base, store] = useState<Awaited<ReturnType<typeof referencePose>>>()
  const [error, warn] = useState('')
  useEffect(() => {
    if (!doc) return
    let live = true
    void referencePose(doc, focus)
      .then((value) => {
        if (live) store(value)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [doc, focus])
  return (
    <figure>
      {base ? (
        <Preview
          doc={base.copy}
          id={focus.marker}
          lit={focus.mode === 'lit'}
          variant={'study/' + JSON.stringify(focus.bases)}
        />
      ) : (
        <div className="sr-proof">{error || '正在复原底姿…'}</div>
      )}
      <figcaption>原底姿 · {focus.bases?.map((b) => b.label || b.asset).join(' / ')}</figcaption>
      {base?.differences.map((delta, i) => (
        <small key={i} className="sr-motion">
          与当前相差　{delta}
        </small>
      ))}
    </figure>
  )
}

export function Viewer({
  reply,
  sync,
  notes,
  change,
  heights,
  measure,
  stacks,
  initial,
  load,
  close,
  tryAction,
  readOnly,
  nameOf,
  badge,
  info,
  busy,
}: {
  reply?: (t: Take, n: string) => void
  notes: Record<string, string>
  change: (notes: Record<string, string>) => void
  heights: Record<string, string>
  measure: (key: string, value: string) => void
  sync: (key: string) => void
  badge: (index: number) => string
  stacks: Stack[]
  initial: number
  load: Loader
  close: () => void
  tryAction: (act: TakeAction, t: Take, note: string) => void
  readOnly: boolean
  nameOf: (t: Take) => string
  info: string
  busy: boolean
}) {
  const [more, toggleMore] = useState(false)
  const [i, select] = useState(initial)
  const [before, pin] = useState(-1)
  const [baseline, base] = useState(false)
  const [siblings, pair] = useState(true)
  const stack = stacks[i] ?? stacks[0],
    take = latest(stack)
  const [view, show] = useState(-1)
  const focus = stack.takes[view] ?? take
  const compare = stack.takes[before]
  const companion =
    focus.source &&
    stacks
      .map((s, k) => ({ take: latest(s), index: k }))
      .find(
        (x) =>
          x.index !== i &&
          x.take.document === focus.document &&
          x.take.source === focus.source &&
          x.take.kind === focus.kind,
      )
  const duo = !!(companion && siblings && !baseline && !compare && focus === take)
  const note = notes[takeKey(focus)] ?? ''
  const editNote = (text: string) => change({ ...notes, [takeKey(focus)]: text })
  const act = (action: TakeAction) => tryAction(action, focus, note)
  const [meta, set] = useState<{ doc?: SceneDocument; key: string }>()
  const tools = useContext(Tools)
  useEffect(() => {
    let alive = true
    void load(focus)
      .then((doc) => {
        if (alive) set({ doc, key: takeKey(focus) })
      })
      .catch(() => {
        if (alive) set({ key: takeKey(focus) })
      })
    return () => {
      alive = false
    }
  }, [load, focus])
  const active = takeKey(focus)
  const shot = useMemo(
    () => (meta?.key === active ? atMarker(meta.doc, focus.marker) : undefined),
    [meta, active, focus.marker],
  )
  const swap = (n: number) => {
    sync(stacks[n].key)
    select(n)
    show(-1)
    pin(-1)
    base(false)
  }
  const pairMembers = (duo && companion ? [companion.index, i] : [i]).sort((a, b) => a - b)
  return (
    <ReviewDialog label="分镜回看" close={close}>
      <div className="sr-review-main">
        <section>
          <div className="sr-view-head">
            <button disabled={!i} aria-label="上一镜" onClick={() => swap(i - 1)}>
              <ChevronLeft size={17} />
            </button>
            <b>
              {badge(i)}　{nameOf(focus)}
            </b>
            <button disabled={i + 1 === stacks.length} aria-label="下一镜" onClick={() => swap(i + 1)}>
              <ChevronRight size={17} />
            </button>
          </div>
          <div className="sr-side-by-side">
            {compare && (
              <figure>
                <ProofImage key={takeKey(compare)} take={compare} load={load} title={nameOf(compare)} />
                <figcaption>对照 · {labelOf(compare)}</figcaption>
              </figure>
            )}
            {baseline && (
              <BaseImage
                key={'base' + takeKey(focus)}
                doc={meta?.key === takeKey(focus) ? meta.doc : undefined}
                focus={focus}
              />
            )}
            {pairMembers.map((k) => {
              const showTake = k === i ? focus : latest(stacks[k])
              return (
                <figure key={takeKey(showTake)}>
                  {duo ? (
                    <button
                      className="sr-paired"
                      type="button"
                      aria-pressed={k === i}
                      aria-label={'选择' + nameOf(showTake)}
                      onClick={() => swap(k)}
                    >
                      <ProofImage take={showTake} load={load} title={nameOf(showTake)} meter />
                    </button>
                  ) : (
                    <ProofImage take={showTake} load={load} title={nameOf(showTake)} meter />
                  )}
                  <figcaption>
                    {duo
                      ? (k === i ? '已选 · ' : '') + badge(k) + ' ' + nameOf(showTake)
                      : '当前查看 · ' + labelOf(showTake)}
                  </figcaption>
                </figure>
              )
            })}
          </div>
          <div className="sr-strip">
            {stacks.map((s, k) => (
              <button key={s.key} aria-pressed={k === i} onClick={() => swap(k)}>
                <ProofImage key={takeKey(latest(s))} take={latest(s)} load={load} title={nameOf(latest(s))} />
                <span>{badge(k)}</span>
              </button>
            ))}
          </div>
        </section>
        <aside>
          <h3>{nameOf(focus)}</h3>
          {shot ? (
            <p className="sr-spec">
              {shot.camera.camera?.focal_mm} mm　/　{shot.camera.camera?.aspect}　/　第 {shot.m.frame} 帧
            </p>
          ) : (
            <p>{meta?.key === active ? '原镜参数暂不可用' : '正在读取原镜…'}</p>
          )}
          {shot && (
            <ShotCheck
              shot={shot}
              take={focus}
              key={active}
              note={note}
              record={readOnly ? undefined : editNote}
              heights={heights}
              measure={measure}
            />
          )}
          {focus.beat && <p>{focus.beat}</p>}
          {focus.adjustment && (
            <details className="sr-intent">
              <summary>初稿的动作与取景依据</summary>
              <p>{focus.adjustment}</p>
            </details>
          )}
          {!!focus.bases?.length && (
            <button
              className="sr-check-pose"
              aria-pressed={baseline}
              onClick={() => {
                pin(-1)
                base(!baseline)
              }}
            >
              <Layers size={14} />
              {baseline ? '退出底姿对照' : '同机位对照底姿'}
            </button>
          )}
          {baseline && (
            <p className="sr-spec">仅还原起始姿态，沿用本镜的站位、朝向、绑定和相机。不会改动场景。</p>
          )}
          {companion && (
            <button
              onClick={() => {
                pair(!duo)
                pin(-1)
                base(false)
                show(-1)
              }}
            >
              {duo ? '单独看这版' : '并排看备选'}
            </button>
          )}
          {focus.warnings?.length ? <p className="sr-review-alert">{focus.warnings.join(' · ')}</p> : null}
          <div className="sr-review-tools">
            <select
              aria-label="回看版本"
              value={takeKey(focus)}
              onChange={(e) => {
                pin(-1)
                base(false)
                show(stack.takes.findIndex((t) => takeKey(t) === e.target.value))
              }}
            >
              {stack.takes.map((t) => (
                <option key={takeKey(t)} value={takeKey(t)}>
                  {labelOf(t)}
                </option>
              ))}
            </select>
            {stack.takes.length > 1 && (
              <button
                aria-pressed={!!compare}
                onClick={() => {
                  base(false)
                  pin(compare ? -1 : stack.takes[0] === focus ? stack.takes.length - 1 : 0)
                }}
              >
                <Layers size={15} />
                {compare ? '结束对照' : '对照旧版'}
              </button>
            )}
          </div>
          {!readOnly && (
            <fieldset disabled={busy}>
              <label>
                给这一版的意见
                <textarea
                  aria-label="给这一版的意见"
                  value={note}
                  placeholder="例如，保留机位。让重心再向前一些。"
                  rows={2}
                  onChange={(e) => editNote(e.target.value)}
                />
              </label>
              {reply && (
                <div className="sr-review-tools ss-converse">
                  <button
                    type="button"
                    className={photographer ? 'sr-accent' : undefined}
                    onClick={() => act('open')}
                  >
                    {photographer ? '调整分镜' : '定位 3D'}
                  </button>
                  <button type="button" aria-expanded={more} onClick={() => toggleMore(!more)}>
                    更多
                  </button>
                  <button
                    type="button"
                    className={photographer ? undefined : 'sr-accent'}
                    onClick={() => reply(focus, note)}
                  >
                    聊这版
                  </button>
                </div>
              )}
              {(!reply || more) && (
                <>
                  <div className="sr-review-grid">
                    {(
                      (reply
                        ? photographer
                          ? ['render']
                          : ['render', 'pick']
                        : [
                            'adjust',
                            'camera',
                            'lighting',
                            'test',
                            'inspect',
                            'render',
                            'open',
                            'pick',
                          ]) as TakeAction[]
                    ).map((a) => (
                      <button key={a} onClick={() => act(a)}>
                        {actionName[a]}
                      </button>
                    ))}
                  </div>
                  <div className="sr-review-tools">
                    {tools && (
                      <tools.Collect
                        documentID={focus.document}
                        revision={focus.revision}
                        markerID={focus.marker}
                        name={nameOf(focus)}
                        image={focus.image}
                        lit={focus.mode === 'lit'}
                      />
                    )}
                    <button className={reply ? '' : 'sr-accent'} onClick={() => act('adopt')}>
                      收录到策划
                    </button>
                  </div>
                </>
              )}
            </fieldset>
          )}
          {info && <div role="alert">{info}</div>}
        </aside>
      </div>
    </ReviewDialog>
  )
}
