import { clearPlanLink, currentPlanLink } from './planLink.ts'
import { generationDemo, studioDemo } from '../shootbinding/version.ts'
import { FieldSheet } from './FieldSheet.tsx'
import { ModeImage, Modes } from './ShotModes.tsx'
import { storedFacts, useShotMode } from './useShotMode.ts'
import { LightPlan } from './LightPlan.tsx'
import { productionDemo } from '../shootbinding/version.ts'
import { SourcePicker } from './SourcePicker.tsx'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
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
import { edition, type PreviewPatch } from './editions.ts'
import { usePlan } from './usePlan.ts'

type Props = DocumentHost & {
  shotAction?: (shot: Shot, scene: SceneDocument | undefined, lit: boolean) => React.ReactNode
  resultsOnly?: boolean
  id: string
  delegate: (message: string, intent?: 'compose' | 'light' | 'brief') => void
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
  const { view, edit, savePreviews, error, sync, flush, changed, reload, refresh } = usePlan(id)
  const [sources, setSources] = useState<Record<string, SceneDocument>>({})
  const [missing, setMissing] = useState<string[]>([])
  const [tab, switchTab] = useState(() =>
    Number(sessionStorage.getItem('view-' + id) ?? (resultsOnly ? 3 : 0)),
  )
  const [pickRef, picker] = useState(false)
  const [seeRef, peek] = useState(false)
  useEffect(() => {
    if (!productionDemo) return
    const openLinkedPlan = () => {
      const link = currentPlanLink()
      if (!link || link.id !== id) return
      sessionStorage.setItem('view-' + id, String(link.tab))
      switchTab(link.tab)
      peek(false)
    }
    openLinkedPlan()
    window.addEventListener('hashchange', openLinkedPlan)
    return () => window.removeEventListener('hashchange', openLinkedPlan)
  }, [id])
  function setTab(next: number) {
    if (next !== tab) clearPlanLink(canvas.id, id)
    switchTab(next)
    sessionStorage.setItem('view-' + id, String(next))
    peek(false)
  }
  const [actor, forActor] = useState(false)
  const [history, showHistory] = useState(false)
  const [busy, pending] = useState(false)
  const [feedback, inform] = useState('')
  const [problem, report] = useState('')
  const [focus, select] = useState(sessionStorage.getItem(id) ?? '')
  const nodes = canvas.nodes.filter((n) => n.metadata.type_key === 'core.scene' && n.data.document_id)
  const plan = view?.plan
  const index = Math.max(
    0,
    plan?.shots.findIndex((s) => (focus ? s.id === focus : !s.adopted && !s.still)) ?? 0,
  )
  const [mode, setMode] = useShotMode(plan?.shots[index])
  const lit = mode === 'lit'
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
          return [key, await (rev ? snapshot(scene, rev) : readScene(scene).then(prepareAttached))] as const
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
  function backToCanvas() {
    clearPlanLink(canvas.id, id)
    close()
  }
  if (!plan || !view)
    return (
      <section className="v8-editor">
        <header>
          <button onClick={backToCanvas}>返回画布</button>
          {error || '读取策划…'}
        </header>
      </section>
    )
  const shot = plan.shots[index] as Shot | undefined
  const board = boardFor(view)
  const ref = referenceOf(board, shot?.reference)
  const current = shot && sources[shot.scene + '@']
  const chosen = shot && sources[sourceKey(shot)]
  const original = shot && atMarker(chosen, shot.marker)
  const live = shot && atMarker(current, shot.marker)
  const facts = shot && (original?.facts ?? storedFacts(shot))
  const different = !!(shot?.adopted && live && original && live.signature !== original.signature)
  const node = nodes.find((n) => n.data.document_id === shot?.scene)
  // A field status update must not write a displayed fallback board over
  // a real location or reference sheet just added by another collaborator.
  const update = (patch: Partial<Plan>) => edit({ ...plan, ...patch })
  const change = (s: Shot, patch: Partial<Shot>) =>
    update({ shots: plan.shots.map((item) => (item.id === s.id ? { ...s, ...patch } : item)) })
  function add() {
    const s = newShot('新镜头 ' + (plan!.shots.length + 1))
    update({ shots: [...plan!.shots, s], order: [...plan!.order, s.id] })
    go(s.id)
  }
  async function ask(task: string, which?: Shot, intent: 'compose' | 'light' | 'brief' = 'brief') {
    if (!(await flush())) return
    const context = which
      ? '，第 ' +
        (index + 1) +
        ' 镜「' +
        which.name +
        '」' +
        (which.adopted ? '采用 v' + which.adopted : '') +
        (original ? '（第 ' + original.m.frame + ' 帧）' : '')
      : ''
    delegate('请先读画布和《' + view!.title + '》' + context + '。' + task + ' 不生图。', intent)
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
  const delegateButton = (text: string, task: string, s?: Shot, intent?: 'compose' | 'light' | 'brief') => (
    <button className="v8-ask" disabled={!!agentState || busy} onClick={() => void ask(task, s, intent)}>
      <Sparkles size={15} />
      {text}
    </button>
  )
  if (productionDemo && tab === 2)
    return (
      <FieldSheet
        title={canvas.project_name}
        plan={plan}
        sources={sources}
        board={board}
        revision={view.revision}
        sync={sync}
        error={error || problem}
        flush={flush}
        reload={reload}
        initial={focus}
        url={location.href.split('#')[0] + '#/creative/canvases/' + canvas.id + '?field=' + id}
        back={() => setTab(3)}
        go={go}
        add={add}
        change={change}
        update={update}
      />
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
            if (await flush()) backToCanvas()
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
      {resultsOnly && tab === 3 && plan.shots.some((s) => s.adopted && !s.protected && !s.clay) && (
        <div className="ex-feedback">
          这组分镜按已选 3D 版本显示。把白模另存到资产库，来源失效后仍能查看。
          <button
            disabled={busy}
            onClick={async () => {
              pending(true)
              try {
                const updates: PreviewPatch[] = []
                for (const s of plan.shots) {
                  if (s.adopted && !s.clay && !s.protected) {
                    const source = sources[sourceKey(s)] ?? (await snapshot(s.scene, s.adopted))
                    updates.push({
                      base: s,
                      patch: {
                        clay: await freeze(source, s.marker),
                        facts: atMarker(source, s.marker)?.facts,
                      },
                    })
                  }
                }
                if (await savePreviews(updates)) inform('已固定结构预览。仍可为同一镜采用成图。')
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
              handoff={studioDemo && plan.shots.length > 0}
              ask={() =>
                void ask(
                  studioDemo && plan.shots.length
                    ? '请在这份策划整理我已选定的整组分镜。核对场景和实际灯位，补齐空白的故事、角色、场地、限制、逐镜动作口令、用光和拍摄顺序。实物与合成任务分开。准备清单逐行写。只补已选镜的空白字段，不覆盖我写的内容、已完成项，不增加镜头或替换来源。'
                    : '请根据已有分镜与现场条件整理准备清单，按行写入 prep，保留手填和已完成事项，不改镜头和草稿。',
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
                        'light',
                      )}
                    {!seeRef &&
                      (shot.still || shot.clay || (shot.marker && chosen)) &&
                      shotAction?.({ ...shot, still: shot[mode] || '' }, chosen, lit)}
                    {shot.marker && !seeRef && <Modes mode={mode} change={setMode} final={!!shot.still} />}
                    {shot.adopted && !shot.protected && lit && chosen && !shot.lit && (
                      <button
                        onClick={async () => {
                          pending(true)
                          try {
                            if (
                              await savePreviews([
                                {
                                  base: shot,
                                  patch: { lit: await freeze(chosen, shot.marker, 'lit'), facts },
                                },
                              ])
                            )
                              inform('试灯图已固定到这一镜')
                          } catch (e) {
                            report((e as Error).message)
                          } finally {
                            pending(false)
                          }
                        }}
                      >
                        固定试灯图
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
                        <ModeImage shot={shot} scene={chosen} mode={mode} />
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
                    {live && !shot.protected && !seeRef && current && (!shot.adopted || different) && (
                      <button
                        className="primary"
                        onClick={async () => {
                          select(shot.id)
                          sessionStorage.setItem(id, shot.id)
                          pending(true)
                          try {
                            const clay = resultsOnly ? await freeze(current, shot.marker) : ''
                            const patch = edition({
                              ...newShot(shot.name, current.id, shot.marker),
                              adopted: current.revision,
                              clay,
                              facts: live.facts,
                            })
                            await savePreviews([{ base: shot, patch }])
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
                    {shot.adopted && !shot.protected && (
                      <button
                        className="v8-border"
                        onClick={() => {
                          if (!resultsOnly || confirm('取消采用后，现场单将跟随当前场景。继续吗？'))
                            change(shot, edition(newShot(shot.name, shot.scene, shot.marker)))
                        }}
                      >
                        取消采用
                      </button>
                    )}
                  </div>
                  {facts && lit && !seeRef && <LightPlan facts={facts} />}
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
                        'compose',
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
                  <SourcePicker
                    key={shot.id}
                    shot={shot}
                    board={board}
                    nodes={canvas.nodes}
                    sources={sources}
                    mode={mode}
                    apply={async (patch, viewMode) => {
                      const selected = sources[patch.scene + '@']
                      if (viewMode === 'lit') {
                        pending(true)
                        report('')
                        try {
                          if (!selected || selected.revision !== patch.adopted || !patch.marker)
                            throw Error('来源已变，请重新选择。')
                          patch = { ...patch, lit: await freeze(selected, patch.marker, 'lit') }
                          if (!(await savePreviews([{ base: shot, patch }]))) return
                          inform('已替换并固定光影图，可在现场单查看。')
                        } catch (e) {
                          report((e as Error).message)
                          return
                        } finally {
                          pending(false)
                        }
                      } else change(shot, patch)
                      setMode(viewMode, { ...shot, ...patch })
                    }}
                  />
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
                      <select
                        aria-label="制作方式"
                        value={shot.method}
                        onChange={(e) => change(shot, { method: e.target.value })}
                      >
                        {Array.from(new Set([...methods, shot.method])).map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {generationDemo ? '拍摄时段' : '开拍时间'}
                      <input
                        type={generationDemo ? 'text' : 'time'}
                        placeholder={generationDemo ? '时刻或第几分' : undefined}
                        title={generationDemo ? shot.time : undefined}
                        value={shot.time}
                        onChange={(e) => change(shot, { time: e.target.value })}
                      />
                    </label>
                  </div>
                  {productionDemo && (
                    <div className="sd-execution">
                      <section className="sp-instruction">
                        <h4>现场实物</h4>
                        <Note
                          key={shot.id + '-real'}
                          value={shot.practical ?? ''}
                          change={(text) => change(shot, { practical: text })}
                          label="现场实物"
                          hint="确认实际携带的道具或替代物"
                        />
                        {facts?.props.length ? (
                          <small>数字模型　{facts.props.join('、')}。现场实物需另确认。</small>
                        ) : null}
                      </section>
                      {shot.method.includes('合成') && (
                        <section className="sp-instruction">
                          <h4>合成目标</h4>
                          <Note
                            key={shot.id + '-cg'}
                            value={shot.composite ?? ''}
                            change={(text) => change(shot, { composite: text })}
                            label="合成目标"
                            hint={
                              shot.method.includes('全合成')
                                ? '最终环境、景深与匹配基准'
                                : '新增物件、光效与遮挡关系'
                            }
                          />
                        </section>
                      )}
                    </div>
                  )}
                  {fields.map(([key, text]) => {
                    const label = productionDemo && key === 'need' ? '另拍素材' : text
                    return (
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
                    )
                  })}
                  {productionDemo && shot.extra && (
                    <section className="sp-instruction">
                      <h4>补拍原因</h4>
                      <Note
                        key={shot.id + '-again'}
                        value={shot.reshoot ?? ''}
                        change={(text) => change(shot, { reshoot: text })}
                        label="补拍原因"
                        hint="待确认"
                      />
                    </section>
                  )}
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
function physical({ m, camera, position, problem }: NonNullable<ReturnType<typeof atMarker>>) {
  if (problem) return '机位待核对 · ' + problem
  return [
    m.frame + ' 帧',
    camera.camera?.focal_mm + ' mm',
    camera.camera?.aspect,
    '机高 ' + position(camera.id)[1].toFixed(2) + ' m（场景 Y=0）',
  ].join('  /  ')
}
