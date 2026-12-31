import { shotView } from '../creative-scene/shots/source.ts'
import { ShotTarget } from '../creative-scene/shots/Album.tsx'
import { photoEdits } from '../creative-scene/shots/photoEdits.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { framePatch, reconcileFrame } from '../creative-scene/state/workingFrame.ts'
import { useStudioFocus } from './useStudioFocus.ts'
import { ResizeAssistant, AssistantComparison } from './Assistant.tsx'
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
import { CameraSession } from './LiveCamera.tsx'
import { useGesture } from './useGesture.ts'
import { LightCompare } from './LightCompare.tsx'
import { constraintStudio, unifiedStudio, poseViewport, liveMonitor, sharedStudio, fixtureStudio } from '../shootbinding/version.ts'
import { ServiceContext, type SetChange, StudioContext, type WorkspaceMemory } from './session.ts'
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
import './viewport.css'

export function Shell({
  children,
  exit,
  dock = false,
}: {
  children: ReactNode
  exit: () => void
  dock?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    if (dock) d.show()
    else d.showModal()
    return () => d.close()
  }, [dock])
  return (
    <dialog
      ref={ref}
      aria-label="摄影师模式"
      aria-modal={!dock}
      data-shared={sharedStudio}
      data-assistant={dock}
      data-select-root=""
      className="pr ph gr-desk"
      onCancel={(e) => {
        e.preventDefault()
        exit()
      }}
    >
      <StudioMenus>{children}</StudioMenus>
      {dock && <ResizeAssistant />}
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
const previousLayout = new WeakMap<NonNullable<PhotographyProps['viewport']>, WorkspaceMemory>()
function useLayoutSettings(viewport?: PhotographyProps['viewport']) {
  const [reference, refer] = useState<string>()
  const [folded, fold] = useState(false)
  const [lock, pin] = useState(true)
  const [memory] = useState<WorkspaceMemory>(() => {
    if (!viewport) return {}
    const last = previousLayout.get(viewport)
    const picked = viewport.selection.active ?? undefined
    // The general editor's current mode takes precedence over the previous panel.
    const lastTab = last?.selection?.active === picked ? last?.tab : undefined
    return {
      ...last,
      viewport,
      picked,
      character: viewport.actor,
      handle: undefined,
      selection: viewport.selection,
      part: viewport.bone ?? '',
      objectTool: viewport.tool,
      tab: constraintStudio && viewport.posing
        ? 'pose'
        : constraintStudio && lastTab === 'pose' ? undefined : lastTab,
      shooting: false,
      orbit: undefined,
      ortho: viewport.camera?.ortho,
    }
  })
  useEffect(() => {
    if (viewport) previousLayout.set(viewport, memory)
  }, [memory, viewport])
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
  const [prompt, ask] = useState(() => !host.quick && !host.doc.shot_id && canSetUp(host.doc) && !answeredSetup(key))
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
  return liveMonitor && (!unifiedStudio || host.quick) ? (
    <CameraSession>
      <Workspace {...host} />
    </CameraSession>
  ) : (
    <Workspace {...host} />
  )
}

function Workspace(host: Host) {
  const { doc, marker, frame, selected } = host
  const independent=!!host.album
  const settings = useLayoutSettings(host.viewport)
  const hold = useRef<LastImage>(undefined)
  useEffect(
    () => () => {
      if (hold.current) URL.revokeObjectURL(hold.current.url)
    },
    [],
  )
  const [reload, refresh] = useState(0)
  const [choice, pick] = useState(() => {
    if (!host.viewport) return selected
    const picked = host.viewport.selection.active ?? selected
    const item = doc.scene.objects.find((o) => o.id === picked)
    return item && actorType(item)
      ? item.id
      : (item?.bone_links?.findLast((k) => k.frame <= frame)?.actor_id ?? host.viewport.actor)
  })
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
    (!host.work || available.length > 0) &&
    available.length !== 1 &&
    !available.some((o) => o.id === choice)
  const [localDirty, mark] = useState(false)
  const active = host.work?.active
  const dirty = host.work ? !!active : localDirty
  const integrated = !!host.work
  const { issue: conflict, canKeep } = useMemo(() => reconcileFrame(doc.scene, active), [doc, active])
  const [busy, wait] = useState(false)
  const [leaving, leave] = useState<() => void>()
  const guard = (fn: () => void) => {
    if (!busy) {
      if (dirty) leave(() => fn)
      else fn()
    }
  }
  const exit = () => (host.quick || host.work ? host.close() : guard(host.close))
  const loaded = useRef('')
  // Adding a second performer keeps the established primary subject.
  const primaryActor = (host.commands && choice!=='new' && !available.some(o=>o.id===choice)
        ? available.find(o=>o.id===base?.actor.id)?.id ?? (base ? available[0]?.id : undefined)
        : choice)
  const requested = [doc.id, doc.shot_id, doc.generation, doc.revision, marker, at?.id, at?.frame ?? frame, choice, reload, host.work?.epoch].join(
    '/',
  )
  useEffect(() => {
    if ((!integrated && dirty) || busy || choose || loaded.current === requested || conflict) return
    let live = true
    void enter(
      doc,
      frame,
      independent ? marker : at?.id,
      primaryActor,
      choice === 'new' ? 'body_female@1' : undefined,
      !!host.quick,
      active,
    ).then(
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
  }, [requested, doc, frame, marker, independent, at?.id, choice, primaryActor, choose, dirty, busy, host.quick, active, integrated, conflict])
  const old = base?.doc.revision !== doc.revision || (!!at && at.id !== base?.shot.id) || (independent && requested !== loaded.current)
  return (
    <Shell dock={host.work?.open} exit={leaving ? () => leave(undefined) : exit}>
      {host.commandPanels}
      {conflict && (
        <div className="ph-guard">
          <div>
            <h3>{conflict}</h3>
            <p>
              {canKeep ? '为冲突项选择要保留的版本。' : '已删除或锁定的物件无法继续手调。'}
              其他手调会保留，助手产物仍在对话中。
            </p>
            <div className="ph-more">
              <button onClick={() => host.work?.resolve(false)}>采用现场改动</button>
              {canKeep && (
                <button className="ph-primary" onClick={() => host.work?.resolve(true)}>
                  保留我的手调
                </button>
              )}
            </div>
          </div>
        </div>
      )}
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
          key={independent ? [base.doc.shot_id??'main',base.doc.unit_revs.objects,base.base.actor?.id,base.shot.frame,reload].join('/')
            :base.doc.revision + base.shot.id + base.actor.id + reload + ':' + loaded.current}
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
    if (!host.leaveScene || dirty || blocked || (!b.hasMarker&&!doc.shot_id)) return
    const source=doc.shot_id ? shotView(doc) : doc
    send({doc:source, marker:doc.shot_id?source.scene.timeline.markers[0]:shot, action})
    host.leaveScene()
  }
  const [lastBase,rememberBase]=useState(b)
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
  const shared = sharedStudio && !quick
  const [shelf, shelve] = useState<ShelfName>(
    (shared && memory.shelf) || (quick ? 'poses' : !host.album && !b.base.actor && !b.hasMarker ? 'people' : 'shots'),
  )
  const chooseShelf = (next: ShelfName) => {
    if (next !== shelf) assets.dismiss()
    if (next !== 'poses') browse(false)
    if (next === 'modifiers') station.open('light')
    memory.shelf = next
    shelve(next)
    fold(false)
  }
  const [error, fail] = useState(''),
    [notice, say] = useState('')
  const [title, name] = useState('')
  const [solo, isolate] = useState('')
  const [preview, previewObject] = useState<Draft>()
  const [stageMove, moveStage] = useState<Draft>()
  // Acknowledging a camera or light movement must not tear down the
  // monitor, pointer controls, shelf, or open input. Only replace its draft.
  if (host.album && lastBase!==b) {
    rememberBase(b)
    save(start(initial))
    previewObject(undefined)
    moveStage(undefined)
  }
  const gesture = useGesture(liveMonitor && !!host.work, (value, key) => {
    if (old || busy || host.blocked || (host.album && lastBase!==b)) {
      fail('现场已更新，请检查本次手调。')
      return
    }
    if (groupMoved(value)) commitGroup(value)
    else commit(value, key)
  })
  const committed = preview ?? gesture.trial ?? stageMove ?? history.now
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
  const confirmed = useMemo(() => {
    try {
      const state = materialize(b, history.now)
      return { state, doc: freeze(b, state) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [b, history.now])
  const baseline = useMemo(() => {
    if (committed === history.now) return confirmed
    try {
      const state = materialize(b, committed)
      return { state, doc: freeze(b, state) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [b, committed, history.now, confirmed])
  const write = async ({ ops, label, id, tab, asset }: SetChange) => {
    if (!host.capture || busy || old || host.blocked) {
      fail('现场正在同步，请稍后再试。')
      return
    }
    if (dirty && !host.work) {
      fail('请先完成当前镜头的手动调整。')
      return
    }
    fail('')
    wait(true)
    try {
      await host.capture(doc.revision, ops, null, label)
      if (id && tab) {
        memory.picked = id
        memory.tab = constraintStudio && tab === 'pose' ? 'person' : tab
        if (memory.tab === 'person') {
          memory.character = id
          memory.part = ''
          memory.handle = undefined
        }
      }
      if (asset) host.library?.placed(asset)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const groupMoved = (draft: Draft) =>
    Object.values(draft.placed ?? {}).find((o) => o.kind === 'group' && history.now.placed?.[o.id] !== o)
  function commitGroup(draft: Draft) {
    const item = groupMoved(draft)
    if (item)
      void write({
        label: '移动组合',
        id: item.id,
        tab: 'prop',
        ops: [{ op: 'update_objects', updates: [{ object_id: item.id, transform: item.transform }] }],
      })
  }
  useEffect(() => {
    if (!stageMove) return
    const cancel = () => moveStage(undefined)
    const finish = () => {
      cancel()
      commitGroup(stageMove)
    }
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  })
  const assets = useAudition(
    b,
    committed,
    baseline.state,
    busy || old,
    (next) => {
      if (shared && next.install) {
        void write({ ...next.install, id: next.id, tab: next.tab })
        return
      }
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
    preview: previewObject,
    confirm: commit,
    memory,
    quick: !!quick,
    personTab: constraintStudio && !quick ? 'person' : 'pose',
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
  useStudioFocus(station, confirmed.doc, host.work?.publish, host.work?.active)
  const blocked = !!preview || busy || host.blocked || old || !!station.solo || showing
  function set(value: Draft, key?: EditKey) {
    if (busy) return
    say('')
    fail('')
    if (gesture.stage(value, key)) return
    if (shared && typeof key === 'symbol' && groupMoved(value)) {
      moveStage(value)
      return
    }
    commit(value, key)
  }
  function commit(value: Draft, key?: EditKey) {
    if (host.work) {
      if (old) return
      try {
        const next = materialize(b, value)
        if (host.album && host.changePhoto) {
          // Compare authored states before any visual constraints are solved.
          const ops = photoEdits(doc.scene,materialize(b,initial),next,shot.frame,b.virtual?.id)
          host.changePhoto(ops,key)
        } else host.work.write(framePatch(shot.frame, b.recorded, next, b.virtual), key)
        save(start(value))
      } catch (error) {
        fail((error as Error).message)
      }
      return
    }
    save((last) => record(last, value, key))
    mark(value !== initial)
  }
  const rewind = (back: boolean) => {
    if (busy) return
    if (showing) return assets.dismiss()
    if (host.work) {
      ;(back ? host.undo : host.redo)?.()
      return
    }
    const next = back ? backward(history) : forward(history)
    if (next === history) {
      if (!dirty) (back ? host.undo : host.redo)?.()
      return
    }
    save(next)
    mark(next.now !== initial)
    fail('')
  }
  const go = async (alt: boolean, replace = false, after?: () => void, fromView = false) => {
    if (blocked || !working.state || !host.capture) return
    if (host.album) {
      const camera = working.state.objects.find(o=>o.id===shot.camera_object_id)
      if (b.doc.shot_frame?.missing || !camera?.camera) return fail('请先在分镜设置中指定机位')
      if(alt && host.album.active){
        const s=host.album.active
        host.album.change({action:'copy',source:{shot_id:s.id,revision:s.revision,generation:s.generation},title:s.title+' · 副本'},'已复制分镜')
      } else {
        const optics = doc.scene.objects.some(o=>o.id===camera.id)
          ? {camera_object_id:camera.id}
          : {view_camera:{transform:camera.transform,camera:camera.camera}}
        await host.album.capture({frame:shot.frame,title:title.trim(),...optics})
      }
      name('')
      chooseShelf('shots')
      return
    }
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
            fromView ? host.commands?.view.current?.viewPose() : undefined,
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
      if (host.work?.comparison) {
        e.preventDefault()
        e.stopImmediatePropagation()
        host.work.comparison.close()
        return
      }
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
      if (host.commands && (e.target as Element)?.closest?.('[data-scene-commands]')) return
      const picking = memory.viewport?.stage?.targetPick
      if (e.key === 'Escape' && picking?.getState()) {
        e.preventDefault()
        e.stopImmediatePropagation()
        picking.setState(null, true)
        return
      }
      if ((e.target as Element)?.closest?.('.cc-agent-panel, .cc-dialog-overlay, .cc-agent-pop, [role=menu]'))
        return
      if (document.querySelector('.cc-agent-shot-view, .cc-workspace .cc-dialog-overlay')) return
      if (host.work?.comparison) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          host.work.comparison.close()
        }
        return
      }
      if (
        host.work?.open &&
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !(e.target as Element)?.closest?.('input,textarea,[role=listbox],.pr-dialog')
      ) {
        const dialog = document.querySelector<HTMLDialogElement>('dialog.ph')
        if (dialog && !dialog.querySelector('[role=listbox],.cc-dialog-overlay')) {
          e.preventDefault()
          dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
        }
        return
      }
      if (
        transfer ||
        saving ||
        (library && !showing) ||
        compare ||
        document.querySelector('dialog.pr-dialog[open],dialog.ph .cc-dialog-overlay') ||
        document.querySelector('dialog.ph [role="listbox"]')
      )
        return
      if (e.defaultPrevented || e.isComposing) return
      if ((e.target as HTMLElement)?.matches('input:not([type=range]),textarea,select,[contenteditable]'))
        return
      if (document.querySelector('.ph-guard')) return
      const k = e.key.toLowerCase()
      if (poseViewport && !e.metaKey && !e.ctrlKey) {
        if (e.repeat || e.altKey || (e.target as HTMLElement)?.matches('input')) return
        if (e.code === 'KeyN' && !e.shiftKey) panel((v) => !v)
        else if (e.code === 'F1' && e.shiftKey) fold((v) => !v)
        else if (e.code === 'KeyT' && e.shiftKey) {
          rail(true)
          swap((v) => !v)
        } else return
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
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
  const copyEquipment = host.copyEquipment && !blocked && !host.work?.comparison
    ? async (source: SceneObject) => {
        fail('')
        wait(true)
        try {
          memory.picked = await host.copyEquipment!(source, station.scene.objects)
          memory.tab = 'prop'
          memory.selection = { active: memory.picked, selected: [memory.picked] }
        } catch (err) {
          fail(err instanceof Error ? err.message : '未能创建器材道具，请重试。')
        } finally {
          wait(false)
        }
      }
    : undefined
  return (
    <ServiceContext.Provider value={shared ? { commands: host.commands && { ...host.commands, busy: blocked || host.commands.busy }, shelf: chooseShelf, savePose:()=>store(true), shot: (copy)=>go(copy,false,undefined,!copy), library: host.library, write, copyEquipment } : null}>
      <AuditionContext.Provider value={assets}>
        <StudioContext.Provider value={station}>
          {shared && <div className="ph-portals" data-scene-dialog-host="" />}
          <header className="ph-top ph-line">
            {!quick && (
              <WorkspaceModes
                photo
                blocked={busy}
                change={() => {
                  assets.dismiss()
                  if (station.current) host.work?.select(station.current.id)
                  exit()
                }}
              />
            )}
            {host.album && <ShotTarget album={host.album} take={()=>void go(false)}
              blocked={busy||old||showing||!!preview||!!gesture.trial} manage={()=>chooseShelf('shots')}/>}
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
            {!host.album && <strong title={shot.name}>{quick ? '' : shot.name}</strong>}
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
            ) : host.album?.port.session.state.conflicts.length ? (
              <button className="ph-alert" onClick={exit}>处理保存冲突</button>
            ) : host.blocked && !host.album?.port.drafts ? (
              host.album?.port.session.state.status==='offline'?'离线 · 保留本地修改':'正在同步'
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
              {!host.album && <button
                title="一键还原当前镜头"
                aria-label="一键还原"
                disabled={showing || busy || !dirty}
                onClick={() => {
                  isolate('')
                  if (host.work) {
                    host.work.write(undefined)
                    reset()
                  } else set(initial)
                }}
              >
                <RotateCcw />
              </button>}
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
            {host.leaveScene && (b.hasMarker||!!doc.shot_id) && (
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
                    <small>{host.album?'请等待本镜保存完成':'先拍下调整或更新本镜'}</small>
                  ) : (
                    <>
                      <button onClick={() => handoff('collect')}>收录到拍摄策划</button>
                      <button onClick={() => handoff('render')}>准备 AI 渲染</button>
                      <button
                        onClick={() => (host.work ? !host.work.open && host.agent?.() : handoff('assist'))}
                      >
                        与助手讨论试灯
                      </button>
                    </>
                  )}
                </div>
              </details>
            )}
            {host.agent && (
              <button
                title="在场景中请助手协作"
                aria-label="助手"
                disabled={host.work ? false : blocked}
                aria-pressed={host.work?.open}
                onClick={() => (host.work ? host.agent?.() : guard(host.agent!))}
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
                title={poseViewport ? '属性栏 (N)' : '属性栏 (B)'}
                onClick={() => panel(!side)}
                aria-label="切换调整面板"
                aria-pressed={side}
              >
                <PanelLeft />
              </button>
              <button
                title={poseViewport ? '器材栏 (Shift F1)' : '器材栏 (N)'}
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
            compactPanel={host.work?.open ? panel : undefined}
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
                source={monitor}
                moving={!!preview || !!gesture.trial || !!stageMove}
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
                <Monitor
                  moving={!!preview || !!gesture.trial || !!stageMove}
                  comparing={!!compare || !!host.work?.comparison}
                  saved={b.hasMarker && !dirty && !showing && !visibleSolo && !stageMove && !old && !b.added}
                  hold={hold}
                  doc={monitor}
                  swap={() => swap(!swapped)}
                  main
                />
              ) : (
                <div role="alert" className="ph-error">
                  {working.error}
                </div>
              )
            }
            plan={<Plan />}
          />
          <Shelf
            album={host.album}
            timeline={host.timeline}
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
                      host.work?.reset()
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
          {host.work?.comparison && (
            <AssistantComparison before={host.work.comparison} current={baseline.doc} />
          )}
          {compare && !host.work?.comparison && fixtureStudio && (
            <LightCompare doc={doc} draft={monitor} from={compare} choose={check} />
          )}
          {compare && !host.work?.comparison && !fixtureStudio && (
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
    </ServiceContext.Provider>
  )
}
