import { Summary } from '../shootexpo/Summary.tsx'
import { freeze, lightBrief } from '../shootexpo/data.ts'
import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  LayoutGrid,
  ImagePlus,
  ArrowUp,
  ArrowDown,
  Check,
  Plus,
  Lock,
  Unlock,
  Sparkles,
  Box,
  RefreshCw,
  Trash2,
  Sun,
  Printer,
} from 'lucide-react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { snapshot, atMarker, methods, newShot, variants, type Shot, type Plan } from './data.ts'
import History from './History.tsx'
import { Preview } from './Preview.tsx'
import { Composition } from './Guide.tsx'
import { Brief } from './Brief.tsx'
import { Note, Dialog, Picture } from './Elements.tsx'
import { boardFor, referenceOf, checkItems } from './board.ts'
import Sequence, { ShotImage, RefChooser, Adopted } from './Sequence.tsx'
import { usePlan } from './usePlan.ts'

type Props = DocumentHost & {
  shotAction?: (shot: Shot, scene: SceneDocument | undefined, lit: boolean) => React.ReactNode
  resultsOnly?: boolean
  id: string
  delegate: (message: string) => void
  Cover?: React.ComponentType<{
    plan: Plan
    scene?: SceneDocument
    edit: () => void
    add: () => void
    brief: () => void
  }>
}
const labels = ['创意与准备', '分镜板', '现场单']
const fields = [
  ['framing', '构图意图'],
  ['cue', '动作口令'],
  ['light', '光位与曝光'],
  ['need', '补拍与合成素材'],
] as const
const num = (i: number) => String(i + 1).padStart(2, '0')
const sourceKey = (s: Shot) => s.scene + '@' + s.adopted
function move<T>(items: T[], at: number, by: number) {
  const next = [...items]
  next.splice(at + by, 0, ...next.splice(at, 1))
  return next
}
function Arrows({ onMove, index, count }: { onMove: (by: number) => void; index: number; count: number }) {
  return (
    <div className="v8-arrows">
      {[-1, 1].map((by) => (
        <button
          key={by}
          aria-label={by < 0 ? '上移' : '下移'}
          disabled={index + by < 0 || index + by >= count}
          onClick={() => onMove(by)}
        >
          {by < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
        </button>
      ))}
    </div>
  )
}

export default function Editor({
  id,
  canvas,
  open,
  close,
  agentOpen,
  setAgent,
  agentState,
  delegate,
  shotAction,
  resultsOnly = false,
  Cover,
}: Props) {
  const { view, edit, error, sync, flush, changed, reload, refresh } = usePlan(id)
  const [sources, setSources] = useState<Record<string, SceneDocument>>({})
  const [missing, setMissing] = useState<string[]>([])
  const [tab, switchTab] = useState(() =>
    Number(sessionStorage.getItem('view-' + id) ?? (resultsOnly ? 3 : 0)),
  )
  const [pickRef, picker] = useState(false)
  const [seeRef, peek] = useState(false)
  function setTab(next: number) {
    switchTab(next)
    sessionStorage.setItem('view-' + id, String(next))
    peek(false)
  }
  const [actor, forActor] = useState(false)
  const [history, showHistory] = useState(false)
  const [lit, light] = useState(false)
  const [busy, pending] = useState(false)
  const [feedback, inform] = useState('')
  const [problem, report] = useState('')
  const [focus, select] = useState(sessionStorage.getItem(id) ?? '')
  const nodes = canvas.nodes.filter((n) => n.metadata.type_key === 'core.scene' && n.data.document_id)
  const plan = view?.plan
  const requestKeys = JSON.stringify(
    Array.from(
      new Set([
        ...nodes.map((n) => n.data.document_id + '@'),
        ...(plan?.shots ?? []).flatMap((s) => (s.scene ? [s.scene + '@', sourceKey(s)] : [])),
      ]),
    ),
  )
  useEffect(() => {
    let dead = false
    const ids = JSON.parse(requestKeys) as string[]
    void Promise.all(
      ids.map(async (key) => {
        const [scene, rev] = key.split('@')
        try {
          return [key, await (rev ? snapshot(scene, rev) : readScene(scene))] as const
        } catch {
          return [key, undefined] as const
        }
      }),
    ).then((rows) => {
      if (dead) return
      setMissing(rows.filter(([, d]) => !d).map(([k]) => k))
      setSources((old) =>
        Object.fromEntries(
          rows.flatMap(([k, d]) => (d ? [[k, old[k]?.revision === d.revision ? old[k] : d]] : [])),
        ),
      )
    })
    return () => {
      dead = true
    }
  }, [requestKeys, changed])
  useEffect(() => {
    if (!agentState) void refresh()
  }, [agentState, refresh])
  function go(id: string) {
    sessionStorage.setItem(view!.id, id)
    select(id)
    setTab(1)
    report('')
  }
  if (!plan || !view)
    return (
      <section className="v8-editor">
        <header>
          <button onClick={close}>返回画布</button>
          {error || '读取策划…'}
        </header>
      </section>
    )
  const index = Math.max(
    0,
    plan.shots.findIndex((s) => (focus ? s.id === focus : !s.adopted)),
  )
  const shot = plan.shots[index] as Shot | undefined
  const board = boardFor(view)
  const ref = referenceOf(board, shot?.reference)
  const current = shot && sources[shot.scene + '@']
  const chosen = shot && sources[sourceKey(shot)]
  const original = shot && atMarker(chosen, shot.marker)
  const live = shot && atMarker(current, shot.marker)
  const different = !!(shot?.adopted && live && original && live.signature !== original.signature)
  const node = nodes.find((n) => n.data.document_id === shot?.scene)
  const update = (patch: Partial<Plan>) => edit({ ...plan, board, ...patch })
  const change = (s: Shot, patch: Partial<Shot>) =>
    update({ shots: plan.shots.map((item) => (item.id === s.id ? { ...s, ...patch } : item)) })
  function add() {
    const s = newShot('新镜头 ' + (plan!.shots.length + 1))
    update({ shots: [...plan!.shots, s], order: [...plan!.order, s.id] })
    go(s.id)
  }
  async function ask(task: string, which?: Shot) {
    if (!(await flush())) return
    const context = which
      ? '，第 ' + (index + 1) + ' 镜「' + which.name + '」' + (live ? '（第 ' + live.m.frame + ' 帧）' : '')
      : ''
    delegate('请先读画布和《' + view!.title + '》' + context + '。' + task + ' 不生图。')
  }
  async function jump() {
    if (!shot || !node || !(await flush())) return
    sessionStorage.setItem(id, shot.id)
    open(node, shot.marker)
  }
  async function branch() {
    if (!shot || !current || busy) return
    pending(true)
    report('')
    if (!(await flush())) {
      pending(false)
      return
    }
    try {
      const result = await variants(current, shot.marker)
      if (resultsOnly) {
        setSources((old) => ({ ...old, [current.id + '@']: result.doc }))
        inform('已在场景同帧增加两个机位，策划保持不变。回到画布「分镜与收录」可对比和替换。')
        return
      }
      const added = result.markers.map((m) => ({
        ...newShot(m.name, current.id, m.id),
        method: shot.method,
        light: shot.light,
        cue: shot.cue,
        need: shot.need,
        framing: '同帧备选，比较轮廓与留白。',
      }))
      setSources((old) => ({ ...old, [current.id + '@']: result.doc }))
      update({ shots: [...plan!.shots, ...added], order: [...plan!.order, ...added.map((s) => s.id)] })
      if (await flush()) go(added[0].id)
      else report('场景已增加两个机位。策划写入未完成，可从来源列表重新选取。')
    } catch (e) {
      report((e as Error).message)
    } finally {
      pending(false)
    }
  }
  const delegateButton = (text: string, task: string, s?: Shot) => (
    <button className="v8-ask" disabled={!!agentState || busy} onClick={() => void ask(task, s)}>
      <Sparkles size={15} />
      {text}
    </button>
  )
  const field = plan.order.map((id) => plan.shots.find((s) => s.id === id)!)
  return (
    <section
      className={'v8-editor' + (resultsOnly ? ' ex-results' : '') + (agentOpen ? ' split' : '')}
      aria-label="拍摄策划"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <button
          className="v8-back"
          disabled={busy}
          onClick={async () => {
            if (await flush()) close()
          }}
        >
          <ArrowLeft size={17} />
          画布
        </button>
        <strong title={canvas.project_name}>{canvas.project_name}</strong>
        <nav>
          {(resultsOnly ? ['概要与准备', '分镜板', '现场单'] : labels).map((label, i) => (
            <button
              key={label}
              disabled={busy}
              aria-pressed={tab === i || (tab === 3 && i === 1)}
              onClick={() => setTab(i === 1 ? 3 : i)}
            >
              {label}
            </button>
          ))}
        </nav>
        <small role="status" className="sp-saved">
          {sync} · v{view.revision}
        </small>
        <button
          onClick={async () => {
            if (await flush()) showHistory(true)
          }}
        >
          修改记录
        </button>
        <button
          aria-label="同步策划和场景"
          title="同步策划和场景"
          onClick={async () => {
            if (await flush()) await refresh()
          }}
        >
          <RefreshCw size={15} />
        </button>
        <button className="v8-assistant" aria-pressed={agentOpen} onClick={() => setAgent(!agentOpen)}>
          <Sparkles size={16} />
          {agentState ? '助手工作中' : '创作助手'}
        </button>
      </header>
      {feedback && (
        <div className="ex-feedback" role="status">
          {feedback}
          <button onClick={() => inform('')}>知道了</button>
        </div>
      )}
      {(error || problem || missing.length > 0) && (
        <div role="alert" className="v8-alert">
          {error || problem || '部分来源或历史版本暂不可读，请检查场景。'}
          <button
            onClick={() => {
              report('')
              void reload()
            }}
          >
            读取最新版本
          </button>
          {error && <button onClick={() => void flush()}>重试保存</button>}
        </div>
      )}
      {pickRef && shot && (
        <Dialog title="为这张分镜选择参考" close={() => picker(false)}>
          <RefChooser
            items={board.refs}
            selected={shot.reference ?? ''}
            choose={(reference) => {
              change(shot, { reference })
              picker(false)
              peek(false)
            }}
          />
          <button
            className="v8-border"
            onClick={() => {
              picker(false)
              setTab(0)
            }}
          >
            <ImagePlus size={15} />
            {resultsOnly ? '查看已选参考' : '去创意板添加图片'}
          </button>
        </Dialog>
      )}
      {history && <History view={view} edit={edit} close={() => showHistory(false)} />}
      {resultsOnly && tab === 3 && plan.shots.some((s) => s.adopted && !s.still) && (
        <div className="ex-feedback">
          这组分镜按已选 3D 版本显示。把白模另存到资产库，来源失效后仍能查看。
          <button
            disabled={busy}
            onClick={async () => {
              pending(true)
              try {
                const shots = [...plan.shots]
                for (const [i, s] of shots.entries()) {
                  if (s.adopted && !s.still) {
                    const source = sources[sourceKey(s)] ?? (await snapshot(s.scene, s.adopted))
                    shots[i] = { ...s, still: await freeze(source, s.marker) }
                  }
                }
                update({ shots })
                await flush()
              } catch (e) {
                report((e as Error).message)
              } finally {
                pending(false)
              }
            }}
          >
            {busy ? '正在保存…' : '保存采用图'}
          </button>
        </div>
      )}
      <fieldset disabled={busy}>
        {tab === 0 ? (
          resultsOnly ? (
            <Summary
              doc={view}
              board={board}
              update={update}
              ask={() =>
                void ask(
                  '请根据已有分镜与现场条件整理准备清单，按行写入 prep，保留手填和已完成事项，不改镜头和草稿。',
                )
              }
            />
          ) : (
            <Brief
              doc={view}
              canvas={canvas}
              board={board}
              update={update}
              go={go}
              grid={() => setTab(3)}
              ask={delegateButton}
              pending={pending}
              busy={busy}
            />
          )
        ) : tab === 3 && Cover && plan.shots.length === 1 ? (
          <Cover
            plan={plan}
            scene={sources[sourceKey(plan.shots[0])]}
            edit={() => go(plan.shots[0].id)}
            add={add}
            brief={() => setTab(0)}
          />
        ) : tab === 3 ? (
          <Sequence
            resultsOnly={resultsOnly}
            plan={plan}
            board={board}
            sources={sources}
            update={update}
            go={go}
            add={add}
            brief={() => setTab(0)}
          />
        ) : tab === 2 ? (
          <div className="v8-scroll">
            <div className="v8-field">
              <div className="v8-line">
                <h2>
                  现场单　{field.filter((s) => s.done).length} / {field.length}
                </h2>
                <button className="v8-border" aria-pressed={actor} onClick={() => forActor(!actor)}>
                  {actor ? '回到摄影师视图' : '给出镜者看'}
                </button>
                <button onClick={() => window.print()}>
                  <Printer size={16} />
                  打印 / PDF
                </button>
              </div>
              {!actor && (
                <div className="sp-prep-strip">
                  {checkItems(plan.prep).map((item, i) => (
                    <span key={i} className={board.checked.includes(item) ? 'is-checked' : ''}>
                      {board.checked.includes(item) && <Check size={13} />}
                      {item}
                    </span>
                  ))}
                </div>
              )}
              {!field.length && (
                <button className="primary" onClick={add}>
                  添加第一镜
                </button>
              )}
              {field.map((s, i) => (
                <article key={s.id}>
                  <ShotImage shot={s} board={board} sources={sources} />
                  <div>
                    <div className="v8-line">
                      <b>
                        {s.time}　{num(plan.shots.indexOf(s))}　{s.name}
                      </b>
                      {!actor && (
                        <small>
                          {s.method} · {s.adopted || s.still ? '已采用' : '待定稿'}
                        </small>
                      )}
                    </div>
                    {!actor && s.marker && (
                      <small>
                        {atMarker(sources[sourceKey(s)], s.marker)
                          ? physical(atMarker(sources[sourceKey(s)], s.marker)!)
                          : '机位待核对'}
                      </small>
                    )}
                    <h3>{s.cue || '自由发挥'}</h3>
                    {!actor && (
                      <>
                        <p>{s.light}</p>
                        <p>补拍　{s.need || '无'}</p>
                        <div className="v8-line">
                          <button
                            className="v8-border"
                            aria-pressed={s.done}
                            onClick={() => change(s, { done: !s.done })}
                          >
                            <Check size={14} />
                            {s.done ? '已拍' : '标为已拍'}
                          </button>
                          <button aria-pressed={s.extra} onClick={() => change(s, { extra: !s.extra })}>
                            {s.extra ? '需补拍' : '标记补拍'}
                          </button>
                          <button onClick={() => go(s.id)}>查看分镜</button>
                          <Arrows
                            index={i}
                            count={field.length}
                            onMove={(by) => update({ order: move(plan.order, i, by) })}
                          />
                        </div>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </div>
        ) : (
          <div className="v8-board">
            <aside className="v8-rail">
              <div className="v8-line">
                <button className="sp-grid-return" onClick={() => setTab(3)}>
                  <LayoutGrid size={15} />
                  整组 · {plan.shots.length}
                </button>
                <button title="添加镜头" aria-label="添加镜头" onClick={add}>
                  <Plus size={18} />
                </button>
              </div>
              {plan.shots.map((s, i) => {
                const old = atMarker(sources[sourceKey(s)], s.marker)
                const now = atMarker(sources[s.scene + '@'], s.marker)
                const outdated = s.follow && s.adopted && old && now && old.signature !== now.signature
                return (
                  <button className="v8-thumb" key={s.id} aria-pressed={index === i} onClick={() => go(s.id)}>
                    <ShotImage shot={s} board={board} sources={sources} />
                    <div>
                      <strong>
                        {num(i)}　{s.name}
                      </strong>
                      <small>
                        {outdated
                          ? '来源已更新'
                          : s.adopted || s.still
                            ? '已采用'
                            : s.marker
                              ? '预演中'
                              : s.reference
                                ? '参考图'
                                : s.guide
                                  ? s.guide + '示意'
                                  : '待构图'}
                        　{s.protected && '已锁定'}
                      </small>
                    </div>
                  </button>
                )
              })}
            </aside>
            {!shot ? (
              <div className="v8-empty">
                <h2>第一镜，想拍到什么？</h2>
                <p>先写创意、手动加镜头，或直接和助手讨论。</p>
                <div className="v8-line">
                  <button className="primary" onClick={() => setTab(0)}>
                    写创意
                  </button>
                  <button className="v8-border" onClick={add}>
                    添加第一镜
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="v8-stage">
                  <div className="v8-line">
                    <strong>
                      {num(index)}　{shot.name}
                    </strong>
                    {ref && (shot.marker || shot.still) && (
                      <button aria-pressed={seeRef} onClick={() => peek(!seeRef)}>
                        {seeRef ? '回到预演' : '看参考'}
                      </button>
                    )}
                    {resultsOnly &&
                      delegateButton(
                        '讨论用光',
                        lightBrief('这一镜' + (shot.marker ? '（分镜 ' + shot.marker + '）' : '')),
                        shot,
                      )}
                    {!seeRef && (shot.still || (shot.marker && chosen)) && shotAction?.(shot, chosen, lit)}
                    {shot.marker && chosen && !seeRef && (
                      <button aria-pressed={lit} onClick={() => light(!lit)}>
                        <Sun size={15} />
                        {lit ? '切回白模' : '光影预演'}
                      </button>
                    )}
                  </div>
                  {ref && ((!shot.marker && !shot.still) || seeRef) ? (
                    <div className="v8-compare">
                      <figure>
                        <div className="v8-frame sp-reference">
                          <Picture item={ref} />
                        </div>
                        <figcaption>
                          视觉参考 · {ref.label}　{ref.note}
                        </figcaption>
                      </figure>
                    </div>
                  ) : shot.still && !shot.marker ? (
                    <div className="v8-compare">
                      <figure>
                        <Adopted shot={shot} />
                        <figcaption>已采用 · 图片</figcaption>
                      </figure>
                    </div>
                  ) : shot.marker ? (
                    <div className="v8-compare">
                      <figure>
                        {shot.still && !lit ? (
                          <Adopted shot={shot} />
                        ) : (
                          <Preview doc={chosen} id={shot.marker} lit={lit} />
                        )}
                        <figcaption>
                          {shot.adopted ? '已采用 v' + shot.adopted : lit ? '当前光影' : '当前白模'}
                          {original && ' · ' + physical(original)}
                        </figcaption>
                      </figure>
                      {different && (
                        <figure>
                          <Preview doc={current} id={shot.marker} lit={lit} />
                          <figcaption>
                            来源 v{current?.revision}　{physical(live!)}
                          </figcaption>
                        </figure>
                      )}
                    </div>
                  ) : (
                    <Composition key={shot.id} shot={shot} change={(patch) => change(shot, patch)} />
                  )}
                  <div className="v8-line">
                    {!shot.marker && nodes[0] && (
                      <button
                        className="v8-border"
                        onClick={async () => {
                          if (await flush()) {
                            sessionStorage.setItem(id, shot.id)
                            open(nodes[0], '')
                          }
                        }}
                      >
                        <Box size={16} />去 3D 场景搭建
                      </button>
                    )}
                    {node && (
                      <button
                        className="v8-border"
                        title="定位当前帧与机位。选中人物后可切换姿态模式"
                        onClick={() => void jump()}
                      >
                        <Box size={16} />
                        进入 3D 调整
                      </button>
                    )}
                    {live && (
                      <button
                        title="围绕当前取景中心左右各旋转约 25°，同帧保留姿态"
                        onClick={() => void branch()}
                      >
                        {busy ? '正在创建…' : '试两个机位'}
                      </button>
                    )}
                    {live && !seeRef && current && (!shot.adopted || different) && (
                      <button
                        className="primary"
                        onClick={async () => {
                          select(shot.id)
                          sessionStorage.setItem(id, shot.id)
                          pending(true)
                          try {
                            const still = resultsOnly ? await freeze(current, shot.marker) : ''
                            change(shot, { adopted: current.revision, still })
                          } catch (e) {
                            report((e as Error).message)
                          } finally {
                            pending(false)
                          }
                        }}
                      >
                        <Check size={16} />
                        {different ? '采用新版' : '采用此版'}
                      </button>
                    )}
                    {shot.adopted && (
                      <button
                        className="v8-border"
                        onClick={() => {
                          if (!resultsOnly || confirm('取消采用后，现场单将跟随当前场景。继续吗？'))
                            change(shot, { adopted: '', still: '' })
                        }}
                      >
                        取消采用
                      </button>
                    )}
                  </div>
                  {different && <small>现场单沿用已采用的版本。确认新构图后，点「采用新版」。</small>}
                  {shot.marker && chosen && !live && <small>未找到当前机位。解除采用前请确认来源。</small>}
                  <div className="v8-line">
                    {!shot.protected &&
                      delegateButton(
                        '请助手补口令',
                        '核对当前机位和故事，只用 write_plan 修改该镜的动作口令和补拍清单，动作要能在现场完成。不要动场景或其他镜头。',
                        shot,
                      )}
                    {live &&
                      delegateButton(
                        '委托新角度',
                        resultsOnly
                          ? '保留手调，只在当前场景同帧增加两台独立摄像机和分镜，不改策划，不改共享布景和已有机位。'
                          : '保留这张和我的手调，按来源最新帧的动作，另建两台独立摄像机和分镜试不同角度，并追加为策划候选。不要改共享布景和已有镜头。',
                        shot,
                      )}
                  </div>
                </div>
                <aside className="v8-inspector">
                  <div className="v8-line">
                    <strong>单镜安排</strong>
                    <Arrows
                      index={index}
                      count={plan.shots.length}
                      onMove={(by) => {
                        select(shot.id)
                        update({ shots: move(plan.shots, index, by) })
                      }}
                    />
                  </div>
                  <div className="sp-name">
                    <Note
                      label="镜头名"
                      short
                      required
                      value={shot.name}
                      hint="命名这张分镜"
                      change={(name) => change(shot, { name })}
                    />
                  </div>
                  {(!resultsOnly || board.refs.length > 0) && (
                    <button
                      className="sp-pick"
                      onClick={() => (board.refs.length ? picker(true) : setTab(0))}
                    >
                      {ref ? <Picture item={ref} /> : <ImagePlus size={15} />}
                      {ref ? '更换参考 · ' + ref.label : '添加视觉参考'}
                    </button>
                  )}
                  <label>
                    分镜来源{shot.adopted ? ' · 取消采用后可换绑' : ''}
                    <select
                      disabled={!!shot.adopted}
                      value={shot.scene ? shot.scene + '@' + shot.marker : ''}
                      onChange={(e) => {
                        const [scene = '', marker = ''] = e.target.value.split('@')
                        change(shot, { scene, marker, adopted: '', still: '' })
                      }}
                    >
                      <option value="">
                        {shot.still ? '已采用图片' : ref ? '使用视觉参考' : '未绑定 3D 机位'}
                      </option>
                      {nodes.map((n) => (
                        <optgroup key={n.id} label={n.metadata.title}>
                          {sources[n.data.document_id + '@']?.scene.timeline.markers.map((m) => (
                            <option key={m.id} value={n.data.document_id + '@' + m.id}>
                              {m.name || '未命名'} · {m.frame} 帧
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      {shot.scene && (!node || !live) && (
                        <option value={shot.scene + '@' + shot.marker}>来源待核对</option>
                      )}
                    </select>
                  </label>
                  {shot.adopted && (
                    <label className="v8-checkbox">
                      <input
                        type="checkbox"
                        checked={shot.follow}
                        onChange={(e) => change(shot, { follow: e.target.checked })}
                      />
                      来源变动时在列表提醒
                    </label>
                  )}
                  <div className="v8-method">
                    <label>
                      制作方式
                      <select value={shot.method} onChange={(e) => change(shot, { method: e.target.value })}>
                        {Array.from(new Set([...methods, shot.method])).map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      开拍时间
                      <input
                        type="time"
                        value={shot.time}
                        onChange={(e) => change(shot, { time: e.target.value })}
                      />
                    </label>
                  </div>
                  {fields.map(([key, label]) => (
                    <section key={key} className="sp-instruction">
                      <h4>{label}</h4>
                      <Note
                        key={shot.id}
                        value={shot[key]}
                        label={label}
                        hint={'添加' + label}
                        change={(value) => change(shot, { [key]: value })}
                      />
                    </section>
                  ))}
                  <div className="v8-line">
                    <button
                      className="v8-border"
                      aria-pressed={shot.protected}
                      onClick={() => change(shot, { protected: !shot.protected })}
                    >
                      {shot.protected ? <Lock size={15} /> : <Unlock size={15} />}{' '}
                      {shot.protected ? '已禁止助手改这条策划' : '锁定本镜策划'}
                    </button>
                    <button
                      aria-label="移除镜头"
                      onClick={() => {
                        if (confirm('从策划移除「' + shot.name + '」？3D 场景保留。'))
                          update({
                            shots: plan.shots.filter((s) => s !== shot),
                            order: plan.order.filter((k) => k !== shot.id),
                          })
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </aside>
              </>
            )}
          </div>
        )}
      </fieldset>
    </section>
  )
}
function physical({ m, camera }: NonNullable<ReturnType<typeof atMarker>>) {
  return [
    m.frame + ' 帧',
    camera.camera?.focal_mm + ' mm',
    camera.camera?.aspect,
    ...(camera.parent_id ? [] : ['机高 ' + camera.transform.position[1].toFixed(2) + ' m']),
  ].join('  /  ')
}
