import { fromDocument } from '../creative-scene/shots/address.ts'
import { artStudio, intentStudio } from '../shootbinding/version.ts'
import { useContext, useState, useEffect, useMemo, useRef } from 'react'
import {
  ArrowLeft,
  Check,
  Box,
  MessageCircle,
  PersonStanding,
  Camera as CameraIcon,
  Sun,
  Undo2,
  Redo2,
} from 'lucide-react'
import { type DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { type SceneDocument } from '../creative-scene/api.ts'
import { builtinPoses } from '../creative-scene/pose/builtin.ts'
import { type Frame } from '../shootdirector/data.ts'
import { Ask } from '../shootdirector/studioTools.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { View } from '../shootpose/View.tsx'
import { Joints, Optics } from '../shootpose/Inspector.tsx'
import { prepareStudio } from '../shootpose/studio.ts'
import { type BodyRig, loadBody } from '../shootpose/body.ts'
import { type Handle, type Change, twist } from '../shootpose/adjust.ts'
import { tryPose, whole } from '../shootpose/frame.ts'
import { syncGrip } from '../shootbinding/grip.ts'
import { readBuiltin } from '../shootpose/builtin.ts'
import {
  start,
  record,
  forward,
  backward,
  type Ledger,
  type EditKey,
  sameLens,
  sameTake,
} from '../shootpose/history.ts'
import { commit, setup, develop, monitor, type Source, type Setup, type EditState } from './session.ts'
import { Overlay } from '../shootset/Overlay.tsx'
import type { Picture } from '../shootset/group.ts'
import './camera.css'

export type CameraRequest = { source: Source; direct?: boolean; references?: Record<string, Picture> }
type Props = {
  host: DocumentHost
  request: CameraRequest
  preventReplace: { current: boolean }
  close: () => void
  render?: (frame: Frame) => void
  collect: (frame: Frame) => void
}
type Tab = 'pose' | 'camera' | 'light'
type Histories = Record<string, Ledger<EditState>>
const dirty = (s: Ledger<EditState>, base: EditState) =>
  !sameTake(s.now.take, base.take) ||
  JSON.stringify(s.now.power) !== JSON.stringify(base.power) ||
  s.now.ev !== base.ev ||
  JSON.stringify(s.now.positions) !== JSON.stringify(base.positions)
const code = (i: number) => String.fromCharCode(65 + i)

function LightView({ doc, base, edit }: { doc: SceneDocument; base: Setup; edit: EditState }) {
  const [settled, set] = useState(edit)
  useEffect(() => {
    const t = setTimeout(() => set(edit), 220)
    return () => clearTimeout(t)
  }, [edit])
  const { shot, key } = useMemo(
    () => ({ shot: monitor(doc, base, settled), key: crypto.randomUUID() }),
    [doc, base, settled],
  )
  return (
    <div className="pc-light" aria-busy={settled !== edit}>
      <Preview doc={shot} id={base.view.m.id} lit variant={key} />
    </div>
  )
}

function StudioBody({
  base,
  edit,
  set,
  tab,
  changeTab,
  log,
  rewind,
  restore,
  strip,
}: {
  base: Setup
  edit: EditState
  set: (v: EditState, key?: EditKey) => void
  tab: Tab
  changeTab: (v: Tab) => void
  log: Ledger<EditState>
  rewind: (back: boolean) => void
  restore: () => void
  strip: React.ReactNode
}) {
  const [rig, load] = useState<BodyRig>()
  const [error, fail] = useState('')
  const [handle, choose] = useState<Handle>('leftHand')
  const [points, toggle] = useState(true)
  const [sidebar, fold] = useState(true)
  const [rail, show] = useState(true)
  const { take } = edit
  useEffect(() => {
    let live = true
    if (base.editable)
      void Promise.all([prepareStudio(), loadBody(take.body)]).then(
        ([, r]) => {
          if (live) load(r)
        },
        (e) => {
          if (live) fail(e.message)
        },
      )
    return () => {
      live = false
    }
  }, [base.editable, take.body])
  const change: Change = (value, key) => set({ ...edit, take: value }, key)
  const original = base.initial.take
  if (error) return <p role="alert">{error}</p>
  if (!rig) return <span className="pc-loading">正在载入关节与机位…</span>
  return (
    <>
      <View
        rig={rig}
        take={take}
        change={change}
        original={original}
        name={base.view.m.name}
        scenery={base.scenery}
        handle={handle}
        setHandle={choose}
        editJoints={points && tab === 'pose'}
        toggleJoints={() => {
          if (tab !== 'pose') {
            changeTab('pose')
            toggle(true)
          } else toggle(!points)
        }}
        undo={() => rewind(true)}
        redo={() => rewind(false)}
        before={!!log.past.length}
        after={!!log.future.length}
        canReset={dirty(log, base.initial)}
        canResetLens={!sameLens(take.lens, original.lens)}
        resetTake={restore}
        resetLens={() => change({ ...take, lens: original.lens })}
        dismiss={() => {}}
        focus={() => {
          fold(!sidebar)
          show(!sidebar)
        }}
        hideLeft={!rail}
        hideRight={!sidebar}
        left={() => show(!rail)}
        right={() => fold(!sidebar)}
        strip={rail && strip}
      />
      {sidebar && (
        <aside className="pr-inspector" aria-label="调整分镜">
          <div className="pr-dials">
            <button onClick={() => changeTab('pose')} aria-pressed={tab === 'pose'}>
              <PersonStanding />
              摆姿
            </button>
            <button onClick={() => changeTab('camera')} aria-pressed={tab === 'camera'}>
              <CameraIcon />
              机位
            </button>
            <button onClick={() => changeTab('light')} aria-pressed={false}>
              <Sun />
              用光
            </button>
          </div>
          <div className="pr-scroll" key={tab}>
            {tab === 'camera' ? (
              <Optics rig={rig} take={take} change={change} />
            ) : (
              <>
                {take.gear.map((g, i) => (
                  <section key={i}>
                    <div className="pr-row">
                      <strong>{g.kind}</strong>
                      <span className="pr-grow" />
                      <small>跟随{g.side === 'left' ? '左' : '右'}手</small>
                    </div>
                    <div className="pr-options">
                      {[-10, 10].map((n) => (
                        <button
                          key={n}
                          onClick={() =>
                            change(
                              twist(rig, take, g.side === 'left' ? 'leftHand' : 'rightHand', [0, 0, 1], n),
                            )
                          }
                        >
                          转腕 {n > 0 ? '+' : ''}
                          {n}°
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
                <Joints
                  rig={rig}
                  take={take}
                  change={change}
                  handle={handle}
                  setHandle={choose}
                  editJoints={points}
                  toggle={() => toggle(!points)}
                />
                <section>
                  <select
                    aria-label="从内置姿态借用动作"
                    value=""
                    onChange={(e) => {
                      const entry = builtinPoses.find((p) => p.id === e.target.value)
                      if (!entry) return
                      try {
                        const next = tryPose(rig, take, readBuiltin(entry), {
                          ...whole,
                          framing: false,
                          gear: false,
                        })
                        change(syncGrip(rig, { ...next, gear: take.gear, lens: take.lens }))
                      } catch (e) {
                        fail((e as Error).message)
                      }
                    }}
                  >
                    <option value="">借用姿态 · 保留机位和道具</option>
                    {builtinPoses.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </section>
              </>
            )}
          </div>
        </aside>
      )}
    </>
  )
}

export function Camera({ host, request, close, collect, render, preventReplace }: Props) {
  const [src, replace] = useState(request.source)
  const { doc, trial } = src
  const groups = useMemo(
    () => trial?.groups ?? doc.scene.timeline.markers.filter((m) => m.camera_object_id).map((m) => [m.id]),
    [trial, doc],
  )
  const [picked, pick] = useState(() =>
    groups.map((g) => (g.includes(src.marker) ? src.marker : g.length === 1 ? g[0] : '')),
  )
  const [focus, select] = useState(src.marker)
  const [history, save] = useState<Histories>({})
  const [tab, show] = useState<Tab>(src.lit ? 'light' : 'pose')
  const [busy, lock] = useState(false)
  const [message, report] = useState('')
  const [leaving, leave] = useState<() => void>()
  const pending = useRef(false)
  const ask = useContext(Ask)
  const base = useMemo(() => setup(doc, focus), [doc, focus])
  const log = history[focus] ?? start(base.initial)
  const { now } = log
  const changed = dirty(log, base.initial)
  const protectedDraft = busy || changed || !!trial
  useEffect(() => {
    preventReplace.current = protectedDraft
    return () => {
      preventReplace.current = false
    }
  }, [protectedDraft, preventReplace])
  const group = groups.findIndex((g) => g.includes(focus))
  const reference = request.references?.[base.view.m.variant_of ?? focus]
  const node = host.canvas.nodes.find((n) => n.data.document_id === doc.id)
  function update(fn: (s: Ledger<EditState>) => Ledger<EditState>) {
    if (pending.current) return
    save((h) => ({ ...h, [focus]: fn(h[focus] ?? start(base.initial)) }))
    report('')
  }
  function set(v: EditState, key?: EditKey) {
    update((h) => record(h, v, key))
  }
  function rewind(back: boolean) {
    update(back ? backward : forward)
  }
  function guard(fn: () => void) {
    if (busy) return
    if (Object.entries(history).some(([id, h]) => dirty(h, setup(doc, id).initial))) leave(() => fn)
    else fn()
  }
  function jump(i: number, id: string) {
    if (busy || leaving) return
    if (!trial && changed) {
      leave(() => () => {
        save({})
        select(id)
        show(doc.scene.timeline.markers.find((m) => m.id === id)?.variant_kind === 'light' ? 'light' : 'pose')
      })
      return
    }
    show(doc.scene.timeline.markers.find((m) => m.id === id)?.variant_kind === 'light' ? 'light' : 'pose')
    select(id)
    pick((rows) => rows.map((x, j) => (i === j ? id : x)))
    report('')
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('.cc-agent-panel,textarea,[contenteditable=true],input:not([type=range])')
      )
        return
      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open],.pr-dialog')) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (leaving) leave(undefined)
        else guard(close)
        return
      }
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        e.stopImmediatePropagation()
        rewind(!e.shiftKey && e.key.toLowerCase() === 'z')
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  // Reference scenes start with two viewing lights. Neither is an approved lighting study.
  const lit =
    base.view.m.variant_kind === 'light' || (base.lamps.length > 0 && (!artStudio || !request.references))
  function continueWith(action: 'adjust' | 'light') {
    if (!node || trial || changed || busy || host.agentState) return
    const m = base.view.m
    const target =
      '「' +
      m.name +
      '」第 ' +
      m.frame +
      ' 帧 · v' +
      doc.revision +
      '（场景 ' +
      doc.id +
      '，分镜 ' +
      m.id +
      '，相机 ' +
      m.camera_object_id +
      '）。'
    const prompt =
      action === 'adjust'
        ? '只给这镜另做一个动作备选，保留当前手改、机位、武器绑定、灯光和其他分镜。我的修改意见是'
        : '这镜动作与机位通过。保留手改和道具绑定，先按现场器材讨论两种布光氛围，给我选。选定后只为该镜在同一场景做实时 GI 试灯，不生图。'
    close()
    host.setAgent(true)
    ask(target + prompt, undefined, action === 'adjust' ? 'shoot-adjust' : 'shoot-lighting', {
      documentID: doc.id,
          shot:doc.shot_id?fromDocument(doc):undefined,
      title: m.name + ' · v' + doc.revision,
      objectIDs: [base.view.camera.id],
      names: [base.view.camera.name],
    })
  }
  function askLight() {
    if (!node || !base.view.m.camera_object_id) return
    host.setAgent(true)
    const m = base.view.m
    ask(
      '以「' +
        m.name +
        '」第 ' +
        m.frame +
        ' 帧为准，保留我调整过的姿态、道具绑定和机位。只在同一场景做一版试灯，用实时 GI 给我看，不生图。',
      undefined,
      'shoot-lighting',
      {
        documentID: doc.id,
          shot:doc.shot_id?fromDocument(doc):undefined,
        title: doc.title || '当前场景',
        objectIDs: [base.view.camera.id],
        names: [base.view.camera.name],
      },
    )
  }
  async function write() {
    if (pending.current) return
    if (trial && picked.includes('')) {
      const i = picked.indexOf('')
      select(groups[i][0])
      report('请点选第 ' + (i + 1) + ' 镜的动作')
      return
    }
    pending.current = true
    lock(true)
    report('')
    try {
      const batch = develop(
        src,
        (trial ? picked : [focus]).map((id) => ({ id, edit: history[id]?.now })),
      )
      const live = await commit(host.canvas.id, batch)
      const marker = batch.markers[trial ? group : 0]
      if (trial) {
        try {
          localStorage.setItem(
            'shoot23.' + doc.id + '.' + trial.study,
            JSON.stringify({
              markers: batch.markers.map((m) => m.id),
              picks: picked.map((v, i) => trial.groups[i].indexOf(v)),
            }),
          )
        } catch {
          /* local hints are optional */
        }
        window.dispatchEvent(new Event('shoot23-saved'))
      }
      host.refresh()
      replace({ doc: live, marker: marker.id })
      save({})
      select(marker.id)
      pick(live.scene.timeline.markers.map((m) => m.id))
      report(intentStudio ? '已保存' : '已保存到场景')
    } catch (e) {
      report((e as Error).message)
    } finally {
      pending.current = false
      lock(false)
    }
  }
  useEffect(() => {
    if (request.direct) void write()
    // Direct adoption is an explicit click, handled once for this mounted request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const naming = doc.scene.timeline.markers.filter((m) => m.camera_object_id && !m.variant_of)
  function number(id: string) {
    const m = doc.scene.timeline.markers.find((v) => v.id === id)!
    const parent = m.variant_of ?? id
    const slot = naming.findIndex((v) => v.id === parent)
    const suffix = doc.scene.timeline.markers.filter((v) => (v.variant_of ?? v.id) === parent)
    return (
      (slot < 0 ? '备选' : String(slot + 1).padStart(2, '0')) +
      (suffix.length > 1 ? code(suffix.indexOf(m)) : '')
    )
  }
  const panel = tab === 'light' || !base.editable
  const stripRef = useRef<HTMLElement>(null)
  useEffect(() => {
    stripRef.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [focus, panel])
  const strip = (
    <nav ref={stripRef} className="pc-strip" aria-label="分镜与候选">
      {groups.map((g, i) => (
        <div key={g[0]}>
          {g.map((id, j) => (
            <button
              key={id}
              aria-label={
                trial
                  ? '第 ' + (i + 1) + ' 镜 ' + code(j)
                  : number(id) + ' ' + doc.scene.timeline.markers.find((m) => m.id === id)?.name
              }
              aria-pressed={focus === id}
              onClick={() => jump(i, id)}
            >
              <span>{trial ? (groups.length > 1 ? i + 1 + ' · ' : '') + code(j) : number(id)}</span>
              {doc.scene.timeline.markers.find((m) => m.id === id)?.name}
              {trial && picked[i] === id && <Check size={14} />}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )
  return (
    <section
      className={'pr pr-desk gr-desk pc-camera' + (host.agentOpen ? ' split' : '')}
      aria-label="摄影师预演"
      data-shot={focus}
      data-revision={doc.revision}
    >
      <header className="pr-row pr-top">
        <button aria-label="返回" onClick={() => guard(close)}>
          <ArrowLeft size={18} />
        </button>
        <strong>{trial ? '试摆 · ' + code(groups[group].indexOf(focus)) : '分镜预演'}</strong>
        <div className="pr-grow" />
        <span className="pc-state" role="status">
          {message ||
            (changed ? '未保存' : intentStudio && trial ? '每镜选一个动作，可手调，保存后可请助手修改' : '')}
        </span>
        {!trial && node && (
          <button
            title="完整 3D 场景"
            onClick={() =>
              guard(() => {
                close()
                host.open(node, focus)
              })
            }
          >
            <Box size={15} /> <span>完整 3D</span>
          </button>
        )}
        <button aria-pressed={host.agentOpen} onClick={() => host.setAgent(!host.agentOpen)}>
          <MessageCircle size={15} />
          <span>助手</span>
        </button>
        {trial || changed ? (
          <button className="pr-key" disabled={busy} onClick={() => void write()}>
            {busy
              ? '保存中…'
              : intentStudio && trial
                ? '保存动作'
                : trial
                  ? groups.length > 1
                    ? '保存选中分镜'
                    : '采用这一版'
                  : '另存为备选'}
          </button>
        ) : (
          node &&
          (intentStudio ? (
            <>
              <button disabled={!!host.agentState} onClick={() => continueWith('adjust')}>
                让助手改动作
              </button>
              <button
                className={lit ? '' : 'pr-key'}
                onClick={() => continueWith('light')}
                disabled={!!host.agentState}
              >
                {lit ? '再讨论布光' : '动作通过，讨论布光'}
              </button>
              {lit && render && (
                <button
                  className="pr-key"
                  disabled={!!host.agentState}
                  onClick={() => render({ node, doc, marker: base.view.m })}
                >
                  灯光通过，准备渲染
                </button>
              )}
              <button
                title="直接收录此版，不渲染"
                onClick={() => collect({ node, doc, marker: base.view.m })}
              >
                收录
              </button>
            </>
          ) : (
            <>
              <button onClick={askLight} disabled={!!host.agentState}>
                请助手试灯
              </button>
              <button className="pr-key" onClick={() => collect({ node, doc, marker: base.view.m })}>
                收录到策划
              </button>
            </>
          ))
        )}
      </header>
      {reference && <Overlay pic={reference} />}
      {leaving && (
        <div className="pc-leave" role="alert">
          当前调整尚未保存。<button onClick={() => leave(undefined)}>继续调整</button>
          <button
            onClick={() => {
              leave(undefined)
              leaving()
            }}
          >
            放弃调整
          </button>
        </div>
      )}
      <div className="pr-panes">
        {panel ? (
          <>
            <main className="pr-center">
              <div className="pr-row pr-viewbar">
                {base.editable && (
                  <button onClick={() => show('pose')}>
                    <ArrowLeft size={14} /> 返回摆姿
                  </button>
                )}
                <button aria-label="撤销" disabled={!log.past.length} onClick={() => rewind(true)}>
                  <Undo2 size={16} />
                </button>
                <button aria-label="重做" disabled={!log.future.length} onClick={() => rewind(false)}>
                  <Redo2 size={16} />
                </button>
                <span>{base.view.m.name}</span>
              </div>
              <LightView key={focus} doc={doc} base={base} edit={now} />
              {strip}
            </main>
            <aside className="pr-inspector">
              <div className="pr-scroll">
                <section>
                  <div className="pr-row">
                    <strong>用光</strong>
                    <span className="pr-grow" />
                    <button className="pr-flat" disabled={!changed} onClick={() => set(base.initial)}>
                      一键还原
                    </button>
                  </div>
                  <label className="pc-power">
                    曝光补偿 <output>{now.ev.toFixed(1)} EV</output>
                    <input
                      type="range"
                      aria-label="曝光补偿"
                      min="-10"
                      max="10"
                      step="0.1"
                      value={now.ev}
                      onChange={(e) => set({ ...now, ev: e.currentTarget.valueAsNumber }, 'ev')}
                    />
                  </label>
                  {!base.editable && <p>这镜包含空景、多人或复杂绑定。请在完整 3D 中调整对象。</p>}
                  {!base.lamps.length && <p>当前只有环境光。保存后可以请助手试灯。</p>}
                  {base.lamps.map((o) => (
                    <div className="pc-lamp" key={o.id}>
                      <label className="pc-power">
                        {o.name}
                        <output>
                          {Number(now.power[o.id].toFixed(2))}
                          {o.light?.type === 'area' ? ' cd/m²' : ''}
                        </output>
                        <input
                          type="range"
                          aria-label={o.name + ' 强度'}
                          min={0}
                          disabled={o.locked}
                          max={Math.max(1, base.initial.power[o.id] * 3)}
                          step="any"
                          value={now.power[o.id]}
                          onChange={(e) =>
                            set(
                              { ...now, power: { ...now.power, [o.id]: e.currentTarget.valueAsNumber } },
                              o.id,
                            )
                          }
                        />
                      </label>
                      {o.light?.type !== 'directional' && (
                        <details>
                          <summary>灯位 · 米</summary>
                          {now.positions[o.id].map((n, j) => (
                            <label key={j} className="pc-power">
                              {['左右', '高度', '前后'][j]}
                              <output>{n.toFixed(2)}</output>
                              <input
                                type="range"
                                aria-label={o.name + ['左右', '高度', '前后'][j]}
                                min={base.initial.positions[o.id][j] - 3}
                                max={base.initial.positions[o.id][j] + 3}
                                disabled={o.locked}
                                step=".01"
                                value={n}
                                onChange={(e) =>
                                  set(
                                    {
                                      ...now,
                                      positions: {
                                        ...now.positions,
                                        [o.id]: now.positions[o.id].map((x, k) =>
                                          j === k ? e.currentTarget.valueAsNumber : x,
                                        ),
                                      },
                                    },
                                    o.id + j,
                                  )
                                }
                              />
                            </label>
                          ))}
                        </details>
                      )}
                    </div>
                  ))}
                </section>
              </div>
            </aside>
          </>
        ) : (
          <StudioBody
            key={focus}
            base={base}
            edit={now}
            set={set}
            tab={tab}
            changeTab={show}
            log={log}
            rewind={rewind}
            restore={() => set(base.initial)}
            strip={strip}
          />
        )}
      </div>
    </section>
  )
}
