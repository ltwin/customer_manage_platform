import { photoID,shotSource } from '../creative-scene/shots/source.ts'
import { fromDocument } from '../creative-scene/shots/address.ts'
import { intentStudio, photographer } from '../shootbinding/version.ts'
import { TargetReply } from '../creative-canvas/editor/replyTarget.ts'
import { studioDemo } from '../shootbinding/version.ts'
import { useState, useContext, useEffect, useRef, useMemo } from 'react'
import { useLocation } from 'react-router-dom'
import {
  ArrowUpRight,
  Box,
  Check,
  ChevronRight,
  CircleAlert,
  Ellipsis,
  Expand,
  Images,
  Lightbulb,
  MessageSquarePlus,
} from 'lucide-react'
import { type ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { roomRecord } from './records.ts'
import { Viewer } from './TakeViewer.tsx'
import { ProofImage, ReviewDialog } from './Proof.tsx'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { atMarker, snapshot } from '../shootdemo/data.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { type Frame } from '../shootdirector/data.ts'
import { RoomContext } from './host.ts'
import {
  actionName,
  latest,
  labelOf,
  type TakeAction,
  type Take,
  takeKey,
  type Stack,
  shortName,
  numberLabel,
  requestedTake,
  frameTools,
  completed,
  contactSheet,
} from './takes.ts'
import './room.css'

// Historical reads are immutable. Share within this turn only, never across accounts.
function useSnapshots() {
  return useMemo(() => {
    const pending = new Map<string, Promise<SceneDocument>>()
    return (t: Take) => {
      const key = t.document + '/' + (photoID(t.marker)?t.marker+'/':'') + t.revision
      const cached = pending.get(key)
      if (cached) return cached
      const next = snapshot(t.document, t.revision,t.marker)
      pending.set(key, next)
      next.catch(() => pending.delete(key))
      if (pending.size > 12) pending.delete(pending.keys().next().value!)
      return next
    }
  }, [])
}
type SheetAction = TakeAction | 'reply'
type Change = { old: Frame; live: Frame; act: SheetAction; take: Take }

export function TakeSheet({
  blocks,
  canvas,
  readOnly: locked,
  running,
  request,
  script,
}: ResultProps & { script?: string }) {
  const readOnly = locked || !!running
  const requested = useMemo(() => requestedTake(request), [request])
  const isLight = request?.some((b) => b.type === 'skill_ref' && b.skill?.display_name.includes('光'))
  const isScript = request?.some((b) => b.type === 'skill_ref' && b.skill?.display_name.includes('渲染'))
  const bridge = useContext(RoomContext)
  const reply = useContext(TargetReply)
  const [resolved, set] = useState<Stack[]>([])
  const [selected, select] = useState('')
  const [info, warn] = useState('')
  const [shown, view] = useState<number>()
  const [choice, ask] = useState<Change>()
  const [pending, wait] = useState(false)
  const [loaded, ready] = useState(false)
  const [attempt, retry] = useState(0)
  const [more, toggle] = useState(false)
  const [names, describe] = useState<Record<string, string>>({})
  const [numbers, stamp] = useState<Record<string, number>>({})
  const load = useSnapshots()
  const tools = completed(blocks, frameTools)
  const ids = tools.map((b) => b.id).join('/')
  const input = useRef(tools)
  input.current = tools
  useEffect(() => {
    if (!ids) return
    let alive = true
    const records = input.current
    void Promise.allSettled(
      records.map(async (b) => ({ tool: String(b.payload.tool_key), detail: await roomRecord(b) })),
    ).then((items) => {
      if (!alive) return
      const shots = contactSheet(items.flatMap((i) => (i.status === 'fulfilled' ? [i.value] : [])))
      set(shots)
      ready(true)
      if (items.some((i) => i.status === 'rejected')) warn('部分回看未读出，点此重试')
    })
    return () => {
      alive = false
    }
  }, [ids, attempt, load])
  const stacks = useMemo(
    () =>
      resolved.length || !requested || running ? resolved : [{ key: takeKey(requested), takes: [requested] }],
    [resolved, requested, running],
  )
  useEffect(() => {
    let alive = true
    // The serial number belongs to the scene's narrative marker. Two tests
    // of shot 02 are labelled 02 A / 02 B even in a separate reply.
    for (const s of stacks) {
      const t = latest(s)
      void load(t)
        .then((d) => {
          if (!alive) return
          const markers = d.scene.timeline.markers
          const m = markers.find((m) => m.id === t.marker)
          if (!m) return
          const position = markers
            .filter((x) => !x.variant_of)
            .findIndex((x) => x.id === (m.variant_of ?? m.id))
          describe((old) => (old[s.key] === m.name ? old : { ...old, [s.key]: m.name }))
          if (position >= 0) stamp((old) => (old[s.key] === position ? old : { ...old, [s.key]: position }))
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [load, stacks])
  const anchor = useRef<HTMLElement>(null)
  const { search } = useLocation()
  const opened = useRef('')
  useEffect(() => {
    // Another shared link can point at the same project in the same tab.
    // Leave only the new turn's dialog open, also on Back / Forward.
    opened.current = ''
    ask(undefined)
    view(undefined)
  }, [search])
  const turn = blocks[0]?.run_id
  useEffect(() => {
    if (!search || opened.current === search || !stacks.length || running) return
    const query = new URLSearchParams(search)
    if (!turn || query.get('turn') !== turn || !query.has('review')) return
    const key = query.get('review')
    const k = key === '1' ? 0 : stacks.findIndex((s) => latest(s).marker === key)
    if (k < 0) return
    opened.current = search
    select(stacks[k].key)
    view(k)
  }, [search, turn, stacks, running])
  const i = Math.max(
    0,
    stacks.findIndex((s) => s.key === selected),
  )
  const stack = stacks[i]
  const note = useRef('')
  const [notes, change] = useState<Record<string, string>>({})
  const [heights, measure] = useState<Record<string, string>>({})
  const flight = useRef(false)
  const reg = useRef(0)
  useEffect(
    () => () => {
      reg.current++
    },
    [],
  )
  if (!ids && !stacks.length) return null
  const message = info && (
    <button
      type="button"
      className="sr-alert"
      role="alert"
      onClick={() => {
        warn('')
        retry(attempt + 1)
      }}
    >
      <CircleAlert size={14} />
      {info}
    </button>
  )
  if (!stack) return !loaded ? <div className="sr-progress">整理分镜…</div> : message || null
  const current = latest(stack)
  const badge = (n: number) => {
    const s = stacks[n],
      t = latest(s)
    const k = numbers[s.key]
    const family =
      t.source && stacks.filter((x) => latest(x).source === t.source && latest(x).document === t.document)
    const letter = family && family.length > 1 ? ' ' + String.fromCharCode(65 + family.indexOf(s)) : ''
    return (k === undefined ? numberLabel(n) : numberLabel(k)) + letter
  }
  const nameOf = (t: Take) =>
    shortName(
      names[t.document + '/' + t.marker] ||
        t.name ||
        canvas.nodes.find((n) => n.data.document_id === t.document)?.metadata.title ||
        '分镜',
    )
  function launch(action: SheetAction, frame: Frame, t: Take) {
    const room = bridge.current
    if (!room || room.host.canvas.id !== canvas.id || room.host.active) {
      warn('请先回到这张画布，再继续处理分镜。')
      return
    }
    if (room.host.agentState && !['open', 'pick', 'adopt', 'render'].includes(action)) {
      warn('助手正在工作，请完成当前对话再委托。')
      return
    }
    view(undefined)
    ask(undefined)
    toggle(false)
    const match = requested?.document === frame.doc.id && requested.marker === frame.marker.id
    if (action === 'reply') {
      if (!reply || !turn) return
      const m = frame.marker
      const title = m.name.replace(/[[\]@「」\r\n]/g, ' ').slice(0, 48)
      const camera = m.camera_object_id
      if (!camera) return
      const label = title + ' · v' + frame.doc.revision
      reply({
        key: takeKey(t),
        run: turn,
        title: label,
        scene: {
          documentID: frame.doc.id,
          shot:frame.doc.shot_id?fromDocument(frame.doc):undefined,
          title: label,
          objectIDs: [camera],
          names: [atMarker(frame.doc, m.id)?.camera.name ?? '机位'],
        },
        context:
          '讨论对象「' +
          title +
          '」 · ' +
          m.frame +
          ' 帧 · v' +
          frame.doc.revision +
          '（场景 ' +
          frame.doc.id +
          '，分镜 ' +
          m.id +
          '，相机 ' +
          camera +
          '，' +
          (t.mode === 'lit' ? '光影' : '结构') +
          '）',
        note: note.current,
      })
      return
    }
    room.work(action, frame, t, note.current, match ? script : undefined)
  }
  async function check(action: SheetAction, t: Take, comment = '', decision?: 'live' | 'old') {
    if (flight.current) return
    const generation = reg.current
    flight.current = true
    wait(true)
    warn('')
    note.current = comment
    try {
      const doc = await load(t)
      const marker = doc.scene.timeline.markers.find((m) => m.id === t.marker)
      if (
        !marker ||
        !atMarker(doc, marker.id) ||
        (t.camera && t.camera !== marker.camera_object_id) ||
        (t.frame != null && t.frame !== marker.frame)
      )
        throw Error('这版机位已不可用，保留截图供对照。')
      const [next, latestCanvas] = await Promise.all([
        photoID(t.marker)?shotSource(t.document,t.marker):readScene(t.document).then(prepareAttached),
        fetchCanvas(canvas.id),
      ])
      if (generation !== reg.current) return
      const node = latestCanvas.nodes.find((n) => n.data.document_id === doc.id)
      if (!node) throw Error('原场景已离开画布，仍可查看这张截图。')
      const liveMarker = next.scene.timeline.markers.find((m) => m.id === t.marker)
      const liveShot = liveMarker && atMarker(next, liveMarker.id)
      if (!liveMarker || !liveShot) throw Error('这枚标记已移除或失去相机，未选用其他镜头。')
      const old = { node, doc, marker },
        live = { node, doc: next, marker: liveMarker }
      const prior = atMarker(doc, marker.id)!
      const changed =
        next.revision !== doc.revision &&
        (liveMarker.frame !== marker.frame ||
          liveMarker.camera_object_id !== marker.camera_object_id ||
          prior.signature !== liveShot.signature)
      if (changed && (!decision || (decision === 'live' && next.revision !== choice?.live.doc.revision))) {
        ask({ old, live, act: action, take: t })
        return
      }
      if (decision === 'old') launch(action, old, t)
      else launch(action, live, { ...t, revision: next.revision, image: changed ? undefined : t.image })
    } catch (e) {
      warn((e as Error).message || '回看来源暂时不可读，请重试。')
      ask(undefined)
    } finally {
      flight.current = false
      wait(false)
    }
  }
  const actions: readonly TakeAction[] = studioDemo
    ? photographer
      ? intentStudio
        ? ['adopt']
        : ['adopt', 'render']
      : ['pick', 'adopt', 'render']
    : ([
        'camera',
        'inspect',
        'test',
        'render',
        'adopt',
        'pick',
        ...(isLight || isScript || current.mode === 'lit' ? ['adjust' as const] : []),
      ] as const)
  return (
    <section className={studioDemo ? 'sr-sheet ss-takes' : 'sr-sheet'} ref={anchor} aria-label="本轮分镜">
      <div className="sr-top">
        <strong>
          <Images size={15} />{' '}
          {running
            ? '正在回看'
            : intentStudio && current.mode === 'lit'
              ? '试灯预演'
              : resolved.length
                ? '分镜回看'
                : '本次委托'}{' '}
          <span>{stacks.length}</span>
        </strong>
        <button type="button" onClick={() => view(i)}>
          <Expand size={13} /> 放大对照
        </button>
      </div>
      <div className="sr-thumbs">
        {stacks.map((s, k) => {
          const t = latest(s)
          return (
            <button
              type="button"
              key={s.key}
              aria-pressed={k === i}
              aria-label={badge(k) + ' ' + nameOf(t)}
              onClick={() => {
                warn('')
                toggle(false)
                select(s.key)
                if (!photographer && studioDemo && !readOnly && reply) void check('reply', t)
              }}
              onDoubleClick={() => (photographer && !readOnly ? void check('open', t) : view(k))}
            >
              <ProofImage key={takeKey(t)} take={t} load={load} title={nameOf(t)} />
              <span>
                <b>{badge(k)}</b>
                {nameOf(t)}
              </span>
              {k === i && (
                <i>
                  <Check size={12} />
                </i>
              )}
            </button>
          )
        })}
      </div>
      <div className="sr-summary">
        <b>{nameOf(current)}</b>
        <small>{labelOf(current)}</small>
        {stack.takes.length > 1 && (
          <button onClick={() => view(i)}>
            {stack.takes.length} 版 <ChevronRight size={12} />
          </button>
        )}
      </div>
      {current.beat && <p>{current.beat}</p>}
      {!!current.warnings?.length && (
        <button type="button" className="sr-alert" onClick={() => view(i)}>
          <CircleAlert size={14} />有 {current.warnings.length} 处待核对
        </button>
      )}
      {running && <p>可放大查看已完成的镜头。想现在接手，可在下方停止或插队补充。</p>}
      {!readOnly && (
        <fieldset disabled={pending}>
          <div className="sr-tools">
            {intentStudio ? (
              <button
                type="button"
                onClick={() => void check(current.mode === 'lit' ? 'reply' : 'adjust', current)}
              >
                <MessageSquarePlus size={14} />
                {current.mode === 'lit' ? '聊这版光' : '让助手改动作'}
              </button>
            ) : studioDemo ? (
              <button type="button" onClick={() => void check('reply', current)}>
                <MessageSquarePlus size={14} />
                聊这版
              </button>
            ) : isLight && current.mode !== 'lit' ? (
              <button type="button" className="sr-accent" onClick={() => void check('test', current)}>
                试这两版光
              </button>
            ) : isScript || current.mode === 'lit' ? (
              <button type="button" className="sr-accent" onClick={() => void check('render', current)}>
                {isScript ? '核对渲染输入' : 'AI 渲染'}
              </button>
            ) : (
              <button type="button" onClick={() => void check('adjust', current)}>
                <MessageSquarePlus size={14} />
                改动作
              </button>
            )}
            {!studioDemo && (
              <button type="button" onClick={() => void check('lighting', current)}>
                <Lightbulb size={14} />
                讨论光影
              </button>
            )}
            <button
              type="button"
              className={photographer && !intentStudio ? 'sr-accent' : undefined}
              onClick={() => void check('open', current)}
            >
              <Box size={14} />
              {intentStudio ? '手动调整' : photographer ? '调整分镜' : '定位 3D'}
            </button>
            <button
              type="button"
              aria-expanded={more}
              aria-label="更多分镜操作"
              onClick={() => toggle(!more)}
            >
              <Ellipsis size={16} />
            </button>
          </div>
          {intentStudio && (
            <div className="sr-tools">
              <button
                type="button"
                className="sr-accent"
                onClick={() => void check(current.mode === 'lit' ? 'render' : 'lighting', current)}
              >
                {current.mode === 'lit' ? '灯光通过，准备 AI 渲染' : '动作通过，讨论布光'}
              </button>
            </div>
          )}
          {more && (
            <div className="sr-options">
              {actions.map((a) => (
                <button type="button" key={a} onClick={() => void check(a, current)}>
                  {actionName[a]}
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {message}
      {shown !== undefined && stacks[shown] && (
        <Viewer
          key={search}
          initial={shown}
          notes={notes}
          change={change}
          heights={heights}
          measure={(id, value) => measure((prev) => ({ ...prev, [id]: value }))}
          reply={studioDemo && reply ? (t, n) => void check('reply', t, n) : undefined}
          sync={select}
          badge={badge}
          stacks={stacks}
          load={load}
          nameOf={nameOf}
          readOnly={readOnly}
          info={info}
          busy={pending}
          close={() => {
            view(undefined)
            requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'nearest' }))
          }}
          tryAction={(a, t, n) => void check(a, t, n)}
        />
      )}
      {choice && (
        <ReviewDialog label="这镜在对话后有改动" close={() => ask(undefined)}>
          <div className="sr-update">
            <div className="sr-side-by-side">
              <figure>
                <ProofImage key={takeKey(choice.take)} load={load} take={choice.take} title="对话原版" />
                <figcaption>对话原版 · v{choice.old.doc.revision}</figcaption>
              </figure>
              <figure>
                <Preview doc={choice.live.doc} id={choice.live.marker.id} lit={choice.take.mode === 'lit'} />
                <figcaption>当前场景 · v{choice.live.doc.revision}</figcaption>
              </figure>
            </div>
            <p>
              选择「{choice.act === 'reply' ? '聊这版' : actionName[choice.act]}
              」使用的版本。定位和渲染需使用当前场景，旧图仍可回看。
            </p>
            <div className="sr-review-tools">
              <button onClick={() => ask(undefined)}>取消</button>
              {!['open', 'render', 'pick'].includes(choice.act) && (
                <button
                  disabled={pending}
                  onClick={() => void check(choice.act, choice.take, note.current, 'old')}
                >
                  沿用对话原版
                </button>
              )}
              <button
                disabled={pending}
                className="sr-accent"
                onClick={() => void check(choice.act, choice.take, note.current, 'live')}
              >
                使用当前场景
              </button>
            </div>
          </div>
        </ReviewDialog>
      )}
    </section>
  )
}
