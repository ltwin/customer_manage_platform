import { Startup } from './Startup.tsx'
import { StudioMenus } from '../shootpose/Choice.tsx'
import { WorkspaceModes } from '../creative-scene/WorkspaceModes.tsx'
import { Transfer, type Quick } from './Transfer.tsx'
import { temporary } from './grounds.ts'
import { validTake } from '../shootpose/assets.ts'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { Save } from '../shootpose/Save.tsx'
import { PhotoReturn, type ReturnShot } from './handoff.ts'
import { useContext, useRef, useLayoutEffect, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Minimize2,
  Star,
  MessageCircle,
  PanelLeft,
  ImagePlus,
  Undo2,
  Redo2,
  RotateCcw,
  PanelBottom,
  PanelRight,
  ChevronDown,
} from 'lucide-react'
import { SetView } from './SetView.tsx'
import { lensIn, subject } from './spatial.ts'
import { Plan } from './Plan.tsx'
import { StudioContext, type WorkspaceMemory } from './session.ts'
import { useStation } from './useStation.ts'
import { Inspector } from './Inspector.tsx'
import { Shelf, type ShelfName } from './Shelf.tsx'
import { WorkLayout } from './WorkLayout.tsx'
import type { PhotographyProps } from '../creative-scene/SceneEditor.tsx'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { shownIn, lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { start, record, backward, forward, type EditKey } from '../shootpose/history.ts'
import {
  actorType,
  atShot,
  canSetUp,
  capture,
  enter,
  freeze,
  materialize,
  type Base,
  type Draft,
} from './scene.ts'
import { update } from './update.ts'
import { Monitor, type LastImage } from './Monitor.tsx'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { Poses } from './Tools.tsx'
import { AuditionContext, useAudition } from './audition.ts'
import './style.css'
import './workplace.css'
import './tools.css'
import './dock.css'
import './audition.css'

export function Shell({ children, exit }: { children: ReactNode; exit: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label="摄影师模式"
      aria-modal="true"
      data-select-root=""
      className="pr ph gr-desk"
      onCancel={(e) => {
        e.preventDefault()
        exit()
      }}
    >
      <StudioMenus>{children}</StudioMenus>
    </dialog>
  )
}

export function Standalone({
  host,
  close,
  asset,
}: {
  host: DocumentHost
  asset?: string
  close: () => void
}) {
  const [doc] = useState(temporary)
  const key = 'v33.pose.' + currentAccount() + '.' + host.canvas.id
  return (
    <Photography
      doc={doc}
      frame={0}
      close={close}
      blocked={false}
      quick={{ host, key, asset, finish: close }}
    />
  )
}
type Host =
  | (PhotographyProps & { quick?: never })
  | (Pick<PhotographyProps, 'doc' | 'frame' | 'close' | 'blocked'> &
      Partial<PhotographyProps> & { quick: Quick })
// The current camera and pose belong to a marker. The photographer's
// workspace and reference image belong to the whole session.
function useLayoutSettings() {
  const [reference, refer] = useState<string>()
  const [folded, fold] = useState(false)
  const [lock, pin] = useState(true)
  const [memory] = useState<WorkspaceMemory>(() => ({}))
  useEffect(
    () => () => {
      if (reference) URL.revokeObjectURL(reference)
    },
    [reference],
  )

  const [swapped, swap] = useState(false)
  const [side, panel] = useState(true)
  const [right, rail] = useState(true)

  return { memory, reference, refer, folded, fold, lock, pin, swapped, swap, side, panel, right, rail }
}
// Keep this local preference separate from the shared scene and its undo stack.
const answered = new Set<string>()
function answeredSetup(key: string) {
  try {
    return answered.has(key) || localStorage.getItem(key) === '1'
  } catch {
    return answered.has(key)
  }
}
function rememberSetup(key: string) {
  answered.add(key)
  try {
    localStorage.setItem(key, '1')
  } catch {
    /* In-memory fallback. */
  }
}

export function Photography(host: Host) {
  const key = 'v33.setup.' + currentAccount() + '.' + host.doc.id
  const [prompt, ask] = useState(() => !host.quick && canSetUp(host.doc) && !answeredSetup(key))
  if (prompt && !host.quick)
    return (
      <Startup
        {...host}
        cancel={host.close}
        finish={() => {
          rememberSetup(key)
          ask(false)
        }}
      />
    )
  return <Workspace {...host} />
}

function Workspace(host: Host) {
  const { doc, marker, frame, selected } = host
  const settings = useLayoutSettings()
  const hold = useRef<LastImage>(undefined)
  useEffect(
    () => () => {
      if (hold.current) URL.revokeObjectURL(hold.current.url)
    },
    [],
  )
  const [reload, refresh] = useState(0)
  const [choice, pick] = useState(selected)
  const [base, ready] = useState<Base>()
  const [problem, fail] = useState('')
  const at = atShot(doc, marker, frame)
  const state = useMemo(() => evaluateChannelsAt(doc.scene, at?.frame ?? frame), [doc, at, frame])
  const visible = shownIn(state.objects)
  const people = state.objects.filter((o) => actorType(o) || !!summaryOf(doc.models, o.model)?.rig?.humanoid)
  const locked = lockedIn(state.objects)
  const available = people.filter((o) => actorType(o) && visible(o.id) && !locked(o.id))
  const choose =
    !base &&
    choice !== 'new' &&
    people.length > 0 &&
    available.length !== 1 &&
    !available.some((o) => o.id === choice)
  const [dirty, mark] = useState(false)
  const [busy, wait] = useState(false)
  const [leaving, leave] = useState<() => void>()
  const guard = (fn: () => void) => {
    if (!busy) {
      if (dirty) leave(() => fn)
      else fn()
    }
  }
  const exit = () => (host.quick ? host.close() : guard(host.close))
  const loaded = useRef('')
  const requested = [doc.id, doc.revision, at?.id, at?.frame ?? frame, choice, reload].join('/')
  useEffect(() => {
    if (dirty || busy || choose || loaded.current === requested) return
    let live = true
    void enter(doc, frame, at?.id, choice, choice === 'new' ? 'body_female@1' : undefined, !!host.quick).then(
      (next) => {
        if (live) {
          loaded.current = requested
          ready(next)
          fail('')
        }
      },
      (e) => {
        if (live) fail(e.message)
      },
    )
    return () => {
      live = false
    }
  }, [requested, doc, frame, at?.id, choice, choose, dirty, busy, host.quick])
  const old = base?.doc.revision !== doc.revision || (!!at && at.id !== base?.shot.id)
  return (
    <Shell exit={leaving ? () => leave(undefined) : exit}>
      {(choose || problem || !base) && !host.quick && (
        <header className="ph-top ph-line">
          <WorkspaceModes photo change={exit} />
        </header>
      )}
      {choose || problem || !base ? (
        <div className="ph-empty">
          <h2>{choose ? '选择主要人物' : problem || '正在准备拍摄…'}</h2>
          {choose && <small>以这个人物为取景和灯光参考。进入影棚后仍可选择其他人物摆姿。</small>}
          {(choose || problem) && (
            <div className="ph-cast">
              {people.map((o, i) => (
                <button
                  key={o.id}
                  disabled={!available.includes(o)}
                  onClick={() => {
                    fail('')
                    pick(o.id)
                    refresh(reload + 1)
                  }}
                >
                  {i + 1}　{o.name}{' '}
                  {!actorType(o)
                    ? '请在通用模式套用'
                    : locked(o.id)
                      ? '已锁定'
                      : !visible(o.id)
                        ? '已隐藏'
                        : ''}
                </button>
              ))}
              {!!people.length && (
                <button
                  onClick={() => {
                    fail('')
                    pick('new')
                    refresh(reload + 1)
                  }}
                >
                  新增素体
                </button>
              )}
              <button onClick={exit}>{host.quick ? '返回画布' : '取消选择'}</button>
            </div>
          )}
        </div>
      ) : (
        <Desk
          hold={hold}
          settings={settings}
          key={base.doc.revision + base.shot.id + base.actor.id + reload}
          {...{ base, host, busy, wait, dirty, mark, guard, exit, leaving }}
          stay={() => leave(undefined)}
          old={old}
          reset={() => {
            pick(base.actor.id)
            refresh(reload + 1)
          }}
        />
      )}
    </Shell>
  )
}
type Props = {
  settings: ReturnType<typeof useLayoutSettings>
  leaving?: () => void
  stay: () => void
  hold: React.RefObject<LastImage | undefined>
  base: Base
  host: Host
  busy: boolean
  wait: (v: boolean) => void
  dirty: boolean
  mark: (v: boolean) => void
  guard: (fn: () => void) => void
  exit: () => void
  old: boolean
  reset: () => void
}
function Desk({
  leaving,
  stay,
  settings,
  hold,
  base: b,
  host,
  busy,
  wait,
  dirty,
  mark,
  guard,
  exit,
  old,
  reset,
}: Props) {
  const { initial, shot, doc } = b
  const { quick } = host
  const { memory, reference, refer, folded, fold, lock, pin, swapped, swap, side, panel, right, rail } =
    settings
  const { send } = useContext(PhotoReturn)
  const handoff = (action: ReturnShot['action']) => {
    if (!host.leaveScene || dirty || blocked || !b.hasMarker) return
    send({ doc, marker: shot, action })
    host.leaveScene()
  }
  const [history, save] = useState(() => {
    if (quick)
      try {
        const raw = JSON.parse(localStorage.getItem(quick.key) ?? 'null')
        if (validTake(raw?.take) && raw.take.body === initial.take.body)
          return start({
            ...initial,
            take: raw.take,
            optics: raw.optics ?? initial.optics,
            ev: raw.ev ?? initial.ev,
            ambient: raw.ambient,
            lamps: raw.lamps ?? [],
            turn: raw.turn,
            offset: raw.offset,
            placed: raw.placed,
            recall: raw.recall,
            tracking: raw.tracking,
            accessories: raw.accessories,
            lighting: Object.fromEntries(
              (raw.adjustments ?? []).flatMap((o: Draft['lamps'][number], i: number) => {
                const id = b.base.lamps[i]?.id
                return o && id ? [[id, { ...o, id }]] : []
              }),
            ),
          } as Draft)
      } catch {
        /* Ignore unreadable local sketches. */
      }
    return start(initial)
  })
  const [compare, check] = useState('')
  const [library, browse] = useState(false)
  const [transfer, apply] = useState(false)
  const [saving, store] = useState(false)
  const [shelf, shelve] = useState<ShelfName>(
    quick ? 'poses' : !b.base.actor && !b.hasMarker ? 'people' : 'shots',
  )
  const chooseShelf = (next: ShelfName) => {
    if (next !== shelf) assets.dismiss()
    if (next !== 'poses') browse(false)
    shelve(next)
    fold(false)
  }
  const [error, fail] = useState(''),
    [notice, say] = useState('')
  const [title, name] = useState('')
  const [solo, isolate] = useState('')
  const committed = history.now
  useEffect(() => {
    if (!quick) return
    try {
      localStorage.setItem(
        quick.key,
        JSON.stringify({
          take: committed.take,
          ev: committed.ev,
          optics: committed.optics,
          ambient: committed.ambient,
          offset: committed.offset,
          turn: committed.turn,
          placed: committed.placed,
          recall: committed.recall,
          tracking: committed.tracking,
          accessories: committed.accessories,
          lamps: committed.lamps.map((o) => committed.lighting[o.id] ?? o),
          adjustments: b.base.lamps.map((o) => committed.lighting[o.id]),
        }),
      )
    } catch {
      fail('本机存储已满，请先另存姿态或应用到场景。')
    }
  }, [quick, b, committed])
  const baseline = useMemo(() => {
    try {
      const state = materialize(b, committed)
      return { state, doc: freeze(b, state) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [b, committed])
  const assets = useAudition(
    b,
    committed,
    baseline.state,
    busy || old,
    (next) => {
      set(next.draft)
      station.inspect(next.id, next.tab)
      browse(false)
    },
    fail,
    quick?.asset,
  )
  const { showing, trial, original } = assets
  const sample = original ? undefined : trial
  const edit = sample?.draft ?? committed
  const { take } = edit
  const working = useMemo(
    () => (sample ? { state: sample.state, doc: freeze(b, sample.state), error: undefined } : baseline),
    [b, baseline, sample],
  )
  // An audition uses the full set, matching the result after applying.
  // Restore the user's isolated light when comparing or cancelling.
  const visibleSolo = sample ? '' : solo
  const monitor = useMemo(() => {
    const s = working.state
    if (!s || !visibleSolo || !s.objects.some((o) => o.id === visibleSolo && o.visible)) return working.doc
    return freeze(b, {
      ...s,
      objects: s.objects.map((o) => (o.light && o.id !== visibleSolo ? { ...o, visible: false } : o)),
    })
  }, [b, working, visibleSolo])
  const station = useStation({
    b,
    edit,
    set: showing ? () => {} : set,
    memory,
    quick: !!quick,
    lockSize: lock,
    solo: visibleSolo,
    isolate,
    snapshot: working.state,
    message: fail,
    showLights: () => chooseShelf('lights'),
    showPeople: () => chooseShelf('people'),
    showPoses: () => {
      chooseShelf('poses')
      panel(true)
      browse(true)
    },
  })
  const blocked = busy || host.blocked || old || !!station.solo || showing
  function set(value: Draft, key?: EditKey) {
    if (busy) return
    say('')
    fail('')
    save((last) => record(last, value, key))
    mark(value !== initial)
  }
  const rewind = (back: boolean) => {
    if (busy) return
    if (showing) return assets.dismiss()
    const next = back ? backward(history) : forward(history)
    if (next === history) {
      if (!dirty) (back ? host.undo : host.redo)?.()
      return
    }
    save(next)
    mark(next.now !== initial)
    fail('')
  }
  const go = async (alt: boolean, replace = false, after?: () => void) => {
    if (blocked || !working.state || !host.capture) return
    wait(true)
    fail('')
    try {
      const n = doc.scene.timeline.markers.length + 1
      const { ops, marker } = replace
        ? update(b, working.state, title)
        : capture(
            b,
            working.state,
            title.trim() || (alt ? shot.name.slice(0, 42) + ' · 备选' : '分镜 ' + String(n).padStart(2, '0')),
            alt,
          )
      await host.capture(
        doc.revision,
        ops,
        marker,
        replace ? '更新当前分镜' : alt ? '新增分镜备选' : '拍摄分镜',
      )
      mark(false)
      if (after) after()
      else reset()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    const d = document.querySelector<HTMLDialogElement>('dialog.ph')
    if (!d) return
    function cancel(e: Event) {
      if ((!transfer && !library && !compare && !showing) || leaving || saving) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (transfer) {
        if (!d?.querySelector('.ph-transfer fieldset:disabled')) apply(false)
      } else if (showing) assets.dismiss()
      else if (library) browse(false)
      else check('')
    }
    d.addEventListener('cancel', cancel, true)
    return () => d.removeEventListener('cancel', cancel, true)
  })
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        transfer ||
        saving ||
        (library && !showing) ||
        compare ||
        document.querySelector('dialog.pr-dialog[open]') ||
        document.querySelector('dialog.ph [role="listbox"]')
      )
        return
      if ((e.target as HTMLElement)?.matches('input:not([type=range]),textarea,[contenteditable]')) return
      if (document.querySelector('.ph-guard')) return
      const k = e.key.toLowerCase()
      if (!e.metaKey && !e.ctrlKey) {
        if (!e.altKey && !e.shiftKey && !e.repeat && ['b', 'n', 't'].includes(k)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (k === 'b') panel((v) => !v)
          if (k === 'n') fold((v) => !v)
          if (k === 't') {
            rail(true)
            swap((v) => !v)
          }
        }
        return
      }
      if (k === 'z' || k === 'y') {
        e.preventDefault()
        e.stopImmediatePropagation()
        rewind(k === 'z' && !e.shiftKey)
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  })
  const { view } = station
  return (
    <AuditionContext.Provider value={assets}>
      <StudioContext.Provider value={station}>
        <header className="ph-top ph-line">
          {!quick && (
            <WorkspaceModes
              photo
              blocked={busy}
              change={() => {
                assets.dismiss()
                exit()
              }}
            />
          )}
          {(quick || host.leaveScene) && (
            <button
              className="ph-back"
              aria-label="返回画布"
              title="返回画布"
              disabled={busy}
              onClick={() => {
                assets.dismiss()
                if (quick) exit()
                else guard(host.leaveScene!)
              }}
            >
              <Minimize2 />
              <span>返回画布</span>
            </button>
          )}
          <i />
          {doc.title !== shot.name && (
            <span className="ph-title" title={doc.title}>
              {doc.title}
            </span>
          )}
          <strong title={shot.name}>{quick ? '' : shot.name}</strong>
          <span className="ph-fill" />
          {station.solo ? (
            <button className="ph-alert" onClick={() => isolate('')}>
              结束单灯预览
            </button>
          ) : busy ? (
            '正在保存…'
          ) : old ? (
            <button className="ph-alert" onClick={() => guard(reset)}>
              场景已更新 · 重新载入
            </button>
          ) : showing ? (
            <span className="ph-alert">{original ? '原画面' : '预览中'}</span>
          ) : quick ? (
            <span className="ph-draft">本机草稿</span>
          ) : dirty ? (
            <span className="ph-alert">未拍摄</span>
          ) : host.blocked ? (
            '正在同步'
          ) : null}
          <div className="ph-line ph-undo">
            <button
              title="撤销 ⌘/Ctrl Z"
              aria-label="撤销"
              disabled={busy || (!showing && !history.past.length && !host.undo)}
              onClick={() => rewind(true)}
            >
              <Undo2 />
            </button>
            <button
              title="重做 ⌘/Ctrl Shift Z"
              aria-label="重做"
              disabled={showing || busy || (!history.future.length && !host.redo)}
              onClick={() => rewind(false)}
            >
              <Redo2 />
            </button>
            <button
              title="一键还原当前镜头"
              aria-label="一键还原"
              disabled={showing || busy || !dirty}
              onClick={() => {
                isolate('')
                set(initial)
              }}
            >
              <RotateCcw />
            </button>
          </div>
          <i />
          <label className="ph-reference" title="添加悬浮参考图">
            <ImagePlus />
            <span>参考图</span>
            <input
              type="file"
              hidden
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) refer(URL.createObjectURL(file))
                e.target.value = ''
              }}
            />
          </label>
          {host.leaveScene && b.hasMarker && (
            <details
              className="ph-share"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.open = false
              }}
            >
              <summary>
                使用本镜
                <ChevronDown />
              </summary>
              <div>
                {dirty || blocked ? (
                  <small>先拍下调整或更新本镜</small>
                ) : (
                  <>
                    <button onClick={() => handoff('collect')}>收录到拍摄策划</button>
                    <button onClick={() => handoff('render')}>准备 AI 渲染</button>
                    <button onClick={() => handoff('assist')}>与助手讨论试灯</button>
                  </>
                )}
              </div>
            </details>
          )}
          {host.agent && (
            <button
              title="在场景中请助手协作"
              aria-label="助手"
              disabled={blocked}
              onClick={() => guard(host.agent!)}
            >
              <MessageCircle />
            </button>
          )}
          {b.hasMarker && host.favorite && (
            <button
              title="收藏当前已保存的分镜"
              aria-label="收藏当前分镜"
              disabled={blocked || dirty}
              onClick={() => host.favorite!(shot)}
            >
              <Star />
            </button>
          )}
          <i />
          <div className="ph-line ph-layout">
            <button
              title="属性栏 (B)"
              onClick={() => panel(!side)}
              aria-label="切换调整面板"
              aria-pressed={side}
            >
              <PanelLeft />
            </button>
            <button
              title="器材栏 (N)"
              onClick={() => fold(!folded)}
              aria-label="切换器材栏"
              aria-pressed={!folded}
            >
              <PanelBottom />
            </button>
            <button
              title="取景与顶视图"
              onClick={() => rail(!right)}
              aria-label="切换取景面板"
              aria-pressed={right}
            >
              <PanelRight />
            </button>
          </div>
        </header>
        <WorkLayout
          {...{ side, right, swapped, reference }}
          clear={() => refer(undefined)}
          inspector={
            library ? (
              <Poses
                close={() => {
                  assets.dismiss()
                  browse(false)
                }}
              />
            ) : (
              <Inspector lock={lock} pin={pin} save={() => store(true)} />
            )
          }
          stage={
            <SetView
              quick={!!quick}
              canResetLens={!showing && (take.lens !== initial.take.lens || !!edit.offset || !!edit.turn)}
              resetLens={() =>
                set({
                  ...edit,
                  take: {
                    ...edit.take,
                    lens: lensIn(
                      initial.take.lens,
                      subject(b, edit).invert().multiply(b.base.view.world(b.actor.id)),
                    ),
                  },
                  optics: initial.optics,
                })
              }
            />
          }
          monitor={
            monitor ? (
              <Monitor hold={hold} doc={monitor} swap={() => swap(!swapped)} main />
            ) : (
              <div role="alert" className="ph-error">
                {working.error}
              </div>
            )
          }
          plan={<Plan />}
        />
        <Shelf
          library={library}
          current={shelf}
          show={chooseShelf}
          folded={folded}
          fold={() => fold(!folded)}
          quick={!!quick}
          busy={busy}
          blocked={blocked || !working.state}
          dirty={dirty}
          title={title}
          name={name}
          compare={check}
          visit={(m) => guard(() => host.visit?.(m))}
          favorite={!dirty && !blocked && host.favorite ? () => host.favorite!(shot) : undefined}
          capture={(mode) => (quick ? apply(true) : void go(mode === 'alternate', mode === 'update'))}
        />
        {(error || notice) && (
          <div
            role="alert"
            className="ph-error"
            onClick={() => {
              fail('')
              say('')
            }}
          >
            {error || notice}
          </div>
        )}
        {leaving && (
          <div className="ph-guard ph-dirty">
            <div>
              <h3>保留当前调整吗？</h3>
              <p>
                {station.solo
                  ? '请先结束单灯预览再保存。'
                  : b.hasMarker
                    ? '将调整保存到当前分镜，保留原分镜编号。'
                    : '拍摄后可在两个工作区回看这镜。'}
              </p>
              <div className="ph-line">
                <button
                  onClick={() => {
                    mark(false)
                    stay()
                    leaving()
                  }}
                >
                  放弃调整
                </button>
                <span className="ph-fill" />
                <button onClick={stay}>继续编辑</button>
                <button
                  className="pr-key"
                  disabled={blocked || !working.state}
                  title={station.solo ? '请先结束单灯预览' : undefined}
                  onClick={() => {
                    stay()
                    void go(false, b.hasMarker, leaving)
                  }}
                >
                  {b.hasMarker ? '更新并继续' : '拍下并继续'}
                </button>
              </div>
            </div>
          </div>
        )}
        {quick && transfer && working.state && (
          <Transfer
            quick={quick}
            b={b}
            edit={edit}
            state={working.state}
            name={title}
            close={() => apply(false)}
          />
        )}
        {saving && (
          <Save
            input={{ draft: { rig: view.rig, take: view.take, asPose: true }, name: title || shot.name }}
            close={() => store(false)}
            onDone={(msg) => {
              store(false)
              say(msg)
            }}
          />
        )}
        {compare && (
          <div className="ph-guard">
            <div className="ph-compare">
              <div className="ph-line">
                <select aria-label="对比来源" value={compare} onChange={(e) => check(e.target.value)}>
                  {doc.scene.timeline.markers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <span className="ph-fill" />
                当前取景<button onClick={() => check('')}>关闭对比</button>
              </div>
              <section>
                <Preview doc={doc} id={compare} lit />
                {working.doc && <Monitor doc={working.doc} swap={() => check('')} />}
              </section>
            </div>
          </div>
        )}
      </StudioContext.Provider>
    </AuditionContext.Provider>
  )
}
