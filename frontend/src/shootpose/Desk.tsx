import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useLocation, useOutlet } from 'react-router-dom'
import {
  Aperture,
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronDown,
  CircleAlert,
  FolderOpen,
  Images,
  Layers,
  Plus,
  X,
} from 'lucide-react'
import {
  read,
  type Asset,
  type Canvas,
  type ProjectPage,
  currentAccount,
} from '../creative-canvas/editor/api.ts'
import { create, projectList, fetchCanvas } from '../shootexpo/data.ts'
import { getPose, validTake } from './assets.ts'
import { builtinPoses } from '../creative-scene/pose/builtin.ts'
import { accessory, builtinPath, modelPath, firstPose, poseCard, readBuiltin, type Card } from './builtin.ts'
import { seat } from './props.ts'
import { type Body, type BodyRig, loadBody, female, male } from './body.ts'
import {
  createScene,
  canvasPath,
  nativeLayout,
  posePath,
  studioObjects,
  toCanvas,
  type SourceFrame,
} from './bridge.ts'
import { blankTake, whole, tryPose, type Base, type Blend, type Take } from './frame.ts'
import { retarget, put, type Handle, type Change } from './adjust.ts'
import { Library } from './Library.tsx'
import { View } from './View.tsx'
import { Inspector, type Panel } from './Inspector.tsx'
import { Dialog } from './Dialog.tsx'
import { Save, type SaveInput } from './Save.tsx'
import { Recall, type Use } from './Recall.tsx'
import {
  applicable,
  backward,
  forward,
  promote,
  record,
  sameLens,
  sameTake,
  start,
  type EditKey,
  type Ledger,
  type Trial,
  type Version,
} from './history.ts'

import { prepareStudio } from './studio.ts'
import { syncGrip, selectItem } from '../shootbinding/grip.ts'
import { Strip } from '../shootbinding/Strip.tsx'
import { appendShot, editStrip, shownLook, shotLimit, withLook, sequence } from '../shootbinding/sequence.ts'
import { badge, version, bindingDemo, productionDemo } from '../shootbinding/version.ts'
type Setup = {
  canvas: Canvas
  rigs: ReturnType<typeof bodyPool>['rigs']
  ensure: (id: Body) => Promise<BodyRig>
  initial: Version
  key: string
  baseline?: string | null
  localCopy?: boolean
  otherCopy?: boolean
  unavailable?: boolean
}
const keyOf = (id: string) => version + '.take.' + currentAccount() + '.' + id
const blank = blankTake()
const empty: Version = { name: '新分镜', description: '', take: blank, original: blank }
function originalPose(rigs: Setup['rigs'], base: Base, stage: Take) {
  // A full pose has its own demonstration stage. For bones-only assets
  // retain the rest of the stage as it was when the asset was selected.
  const t = base.guide ?? stage
  const take = tryPose(rigs[t.body], t, base, whole)
  return bindingDemo ? syncGrip(rigs[t.body], take) : take
}
async function restore(raw: string | null, rigs: Setup['rigs']): Promise<Version | undefined> {
  try {
    const d = JSON.parse(raw ?? 'null') as Version | null
    if (!d || !validTake(d.take) || typeof d.name !== 'string' || typeof d.description !== 'string') return
    if (bindingDemo && d.shots) {
      d.shots = Array.isArray(d.shots)
        ? d.shots
            .filter(
              (s) =>
                s &&
                typeof s.id === 'string' &&
                typeof s.name === 'string' &&
                typeof s.description === 'string' &&
                validTake(s.take) &&
                validTake(s.original),
            )
            .slice(0, shotLimit)
        : []
      if (!d.shots.some((s) => s.id === d.focusShot)) delete d.focusShot
    }
    // A migrated V11.1 demo asset may still occur in a local draft. Only
    // remap an old account ID after checking its identity and retirement.
    const preset =
      d.assetID &&
      (poseCard(d.assetID)?.builtin ??
        builtinPoses.find(
          (p) => p.category === 'cosplay' && p.label === d.name && p.source.note === d.description,
        ))
    if (preset && d.assetID) {
      let builtin = d.assetID === preset.id
      if (!builtin) {
        try {
          const old = await read<Asset>('/assets/' + encodeURIComponent(d.assetID))
          builtin =
            old.kind === 'pose' &&
            !!old.deleted_at &&
            old.title === d.name &&
            old.description === d.description
        } catch {
          // An expired account attachment can no longer supply a baseline.
          builtin =
            validTake(d.original) && sameTake(d.original, originalPose(rigs, readBuiltin(preset), blank))
        }
      }
      if (builtin)
        return {
          ...d,
          assetID: preset.id,
          original: validTake(d.original) ? d.original : originalPose(rigs, readBuiltin(preset), blank),
        }
    }
    if (validTake(d.original)) return d
    // Earlier V11.1 drafts stored only the current take. Recover the
    // original asset without replacing the photographer’s unsaved edits.
    if (typeof d.assetID === 'string' && d.assetID) {
      try {
        const a = await read<Asset>('/assets/' + encodeURIComponent(d.assetID))
        return { ...d, original: originalPose(rigs, await getPose(a), d.take) }
      } catch {
        // Archived or unavailable asset. Use the first recovered draft.
      }
    }
    return { ...d, original: d.take }
  } catch {
    /* A corrupt local draft must not make the asset library unavailable. */
  }
}
// Keep a rig private to the active desk. Loading a different body must never
// destroy the current rehearsal on a failed download.
function bodyPool() {
  const loaded = new Map<Body, BodyRig>()
  const need = (id: Body) => {
    const body = loaded.get(id)
    if (!body) throw Error('请先载入所选素体')
    return body
  }
  const rigs = {
    get [female]() {
      return need(female)
    },
    get [male]() {
      return need(male)
    },
  }
  const ensure = async (id: Body) => {
    if (!loaded.has(id)) {
      try {
        const rig = await loadBody(id)
        loaded.set(id, rig)
      } catch (err) {
        throw Error((id === female ? '女' : '男') + '素体暂不可用，请重试。' + (err as Error).message)
      }
    }
    return need(id)
  }
  return { rigs, ensure }
}
async function setup(id: string): Promise<Setup> {
  const key = keyOf(id)
  const { rigs, ensure } = bodyPool()
  let saved: Version | undefined
  let baseline: string | null = null,
    raw: string | null = null,
    localCopy = false,
    otherCopy = false
  try {
    baseline = localStorage.getItem(key)
    const branch = productionDemo ? sessionStorage.getItem(key + '.copy') : null
    localCopy = !!branch && sessionStorage.getItem(key + '.prefer') !== 'shared'
    otherCopy = !!branch && !localCopy
    raw = localCopy ? branch : baseline
    saved = JSON.parse(raw ?? 'null')
  } catch {
    /* Invalid drafts are ignored by restore. */
  }
  const state = { baseline, localCopy, otherCopy }
  const needs = new Set<Body>()
  if (validTake(saved?.take)) {
    for (const look of [saved, ...(Array.isArray(saved?.shots) ? saved.shots : [])]) {
      for (const t of [look?.take, look?.original]) if (validTake(t)) needs.add(t.body)
    }
  }
  if (!needs.size) needs.add((firstPose && readBuiltin(firstPose).guide?.body) || blank.body)
  const [canvas] = await Promise.all([fetchCanvas(id), prepareStudio(), ...Array.from(needs, ensure)])
  const draft = await restore(raw, rigs)
  if (draft) {
    if (productionDemo)
      try {
        const focus = sessionStorage.getItem(key + '.focus')
        if (focus !== null) draft.focusShot = draft.shots?.some((t) => t.id === focus) ? focus : undefined
      } catch {
        /* The selection is optional. */
      }
    return { ...state, canvas, rigs, ensure, key, initial: draft }
  }
  // A fresh canvas needs no writes to a personal library.
  if (firstPose) {
    const base = readBuiltin(firstPose)
    const take = originalPose(rigs, base, blank)
    return {
      canvas,
      rigs,
      ensure,
      key,
      ...state,
      initial: {
        name: base.title,
        description: base.description,
        assetID: firstPose.id,
        take,
        original: take,
      },
    }
  }
  return { ...state, canvas, rigs, ensure, key, initial: empty, unavailable: true }
}
export function Rehearsal() {
  const id = useParams().canvasID!
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  const catalog = useOutlet()
  const [data, ready] = useState<Setup>()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let alive = true
    fail('')
    void setup(id).then(
      (r) => {
        if (alive) {
          localStorage.setItem('director.recent', id)
          ready(r)
        }
      },
      (e: Error) => {
        if (alive) fail(e.message)
      },
    )
    return () => {
      alive = false
    }
  }, [id, attempt])
  return data && data.canvas.id === id ? (
    <>
      <div hidden={!!catalog}>
        <Desk
          key={id}
          data={data}
          browsing={!!catalog}
          picked={catalog ? null : params.get('asset')}
          hand={params.get('hand') === 'left' ? 'left' : 'right'}
        />
      </div>
      {catalog}
    </>
  ) : (
    <div className="pr pr-loading">
      <Aperture />
      {error || '正在打开分镜预演…'}
      {error && (
        <>
          <button onClick={() => retry((n) => n + 1)}>重试</button>
          <Link to={canvasPath(id)}>返回画布</Link>
        </>
      )}
    </div>
  )
}

function Projects({ current, close }: { current: Canvas; close: () => void }) {
  const [list, load] = useState<ProjectPage['items']>([])
  const [name, edit] = useState('')
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const navigate = useNavigate()
  useEffect(() => {
    void projectList().then(load, (e) => fail(e.message))
  }, [])
  const go = (id: string) => {
    close()
    navigate(posePath(id))
  }
  return (
    <Dialog name="切换项目" close={close} busy={busy}>
      <form
        className="pr-row"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim() || busy) return
          work(true)
          void create(name.trim()).then(go, (err) => {
            work(false)
            fail(err.message)
          })
        }}
      >
        <input
          placeholder="新项目名称"
          aria-label="新项目名称"
          maxLength={50}
          value={name}
          onChange={(e) => edit(e.target.value)}
        />
        <button className="pr-key" disabled={!name.trim() || busy}>
          <Plus />
          新建
        </button>
      </form>
      {error && (
        <p className="pr-failure" role="alert">
          {error}
        </p>
      )}
      <div className="pr-projects">
        {list.map((p) => (
          <button key={p.id} disabled={busy} onClick={() => go(p.default_canvas_id)}>
            <FolderOpen />
            {p.name}
            <span className="pr-grow" />
            {current.id === p.default_canvas_id ? <Check /> : <ArrowUpRight />}
          </button>
        ))}
      </div>
    </Dialog>
  )
}

function Desk({
  data,
  picked,
  browsing,
  hand,
}: {
  data: Setup
  picked: string | null
  browsing: boolean
  hand: 'left' | 'right'
}) {
  const { canvas, rigs } = data
  const [history, setHistory] = useState(() => start(data.initial))
  const [sources, bump] = useState(0)
  const [previews, attempt] = useState<Ledger<Trial>>()
  const [prefs, remember] = useState<Blend>(whole)
  const [tab, open] = useState<Panel>(bindingDemo ? 'gear' : 'pose')
  const [handle, select] = useState<Handle>('rightHand')
  const [joints, bones] = useState(false)
  const [ref, pin] = useState<Asset>()
  const [source, recall] = useState<Asset>()
  const [saving, save] = useState<SaveInput>()
  const [browse, switchTo] = useState(!!data.initial.fromShot)
  const [builtin, showBuiltin] = useState(
    () => !!data.initial.fromShot || !data.initial.assetID || !!poseCard(data.initial.assetID),
  )
  const [gearSide, setGearSide] = useState<'left' | 'right'>()
  const [projects, more] = useState(false)
  const [hideLeft, hideL] = useState(false)
  const [hideRight, hideR] = useState(() => window.innerWidth <= 880)
  const [working, work] = useState('')
  const [err, fail] = useState(data.unavailable ? '所选姿态暂不可用，请换一项。' : '')
  const [notice, notify] = useState('')
  const [grouped, group] = useState(false)
  const [postName, rename] = useState<string>()
  const [changed, setChanged] = useState(false)
  const navigate = useNavigate()
  const openCatalog = (query: string) => navigate(posePath(canvas.id) + '/assets?' + query)
  const importFile = useRef<HTMLInputElement>(null)
  const posting = useRef<ReturnType<typeof createScene> | undefined>(undefined)
  const running = useRef(false)
  const board = history.now
  const now = bindingDemo ? shownLook(board) : board
  const trial = previews?.now
  const selected = trial && applicable(trial) ? trial.version : now
  const { take, original } = selected
  const rig = rigs[take.body]
  const timeline = previews ?? history
  const mix = trial?.options ?? prefs
  // A part selection may arrive while the card's asset revision is loading.
  // Read the most recent mix at completion, without copying a past mirror.
  const requested = useRef<Blend>(whole)
  const rememberMix = (options: Blend) => {
    requested.current = { ...options, mirror: false }
    remember(requested.current)
  }
  const slider = useRef<symbol | undefined>(undefined)
  const dialog = !!saving || !!source || projects || postName !== undefined
  const hideBoth = hideLeft && hideRight
  const setTab = (key: Panel) => {
    open(key)
    hideR(false)
    if (window.innerWidth <= 880) hideL(true)
  }
  useEffect(() => {
    const narrow = window.matchMedia('(max-width:880px)')
    const adapt = () => {
      if (narrow.matches) {
        if (!hideLeft) hideR(true)
      } else if (!hideBoth) {
        hideL(false)
        hideR(false)
      }
    }
    narrow.addEventListener('change', adapt)
    return () => narrow.removeEventListener('change', adapt)
  }, [hideLeft, hideBoth])
  const resetError = () => fail('')
  const run = async (text: string, fn: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    resetError()
    work(text)
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      work('')
      running.current = false
    }
  }
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => notify(''), 3600)
    return () => clearTimeout(id)
  }, [notice])
  const draftState = useRef({
    prior: data.baseline ?? null,
    last: JSON.stringify({ ...data.initial, focusShot: undefined }),
    fork: !!data.localCopy,
  })
  const [localCopy, keepCopy] = useState(!!data.localCopy)
  useEffect(() => {
    if (!productionDemo) return
    try {
      sessionStorage.setItem(data.key + '.focus', board.focusShot ?? '')
    } catch {
      /* Selection is optional. */
    }
  }, [data.key, board.focusShot])
  useEffect(() => {
    if (!changed) return
    const message = () => fail('本机草稿写入失败，请先收藏分镜再离开。')
    if (!productionDemo) {
      try {
        localStorage.setItem(data.key, JSON.stringify(board))
      } catch {
        message()
      }
      return
    }
    const text = JSON.stringify({ ...board, focusShot: undefined })
    const state = draftState.current
    if (state.last === text) return
    const persist = () => {
      if (state.last === text) return
      if (state.fork || localStorage.getItem(data.key) !== state.prior) {
        // A stale tab keeps its own work. Browsing cannot overwrite the
        // other tab's recording or change its selected shot.
        sessionStorage.setItem(data.key + '.copy', text)
        sessionStorage.removeItem(data.key + '.prefer')
        state.fork = true
        if (!localCopy) notify('另一页已更新。本页改动已单独暂存，请在关闭标签页前收藏或加入画布。')
        keepCopy(true)
      } else {
        localStorage.setItem(data.key, text)
        state.prior = text
      }
      state.last = text
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.locks)
        void navigator.locks.request(data.key, persist).catch(message)
      else persist()
    } catch {
      message()
    }
  }, [data.key, board, changed, localCopy])
  const commit = (next: Version, key?: EditKey, includePreview = false) => {
    const time = Date.now()
    setHistory((h) => {
      const store = (v: Version) => (bindingDemo ? withLook(h.now, v) : v)
      return record(includePreview && previews ? promote(h, previews, store) : h, store(next), key, time)
    })
    setChanged(true)
    attempt(undefined)
  }
  const activeBoard = board
  const sequenceEdit = (op: 'add' | 'earlier' | 'later' | 'remove') => {
    const next = op === 'add' ? appendShot(board, crypto.randomUUID(), selected) : editStrip(board, op)
    setHistory(record(history, next))
    setChanged(true)
    attempt(undefined)
    if (op === 'add')
      notify(
        board.focusShot ? '已复制，正在编辑副本' : '已记录第 ' + next.shots!.length + ' 镜，可继续调整草稿',
      )
    if (op === 'remove') notify('已移除这一镜，可撤销')
  }
  const browseShot = (id?: string) => {
    attempt(undefined)
    setHistory((h) => ({ ...h, now: { ...h.now, focusShot: id }, last: undefined }))
    setGearSide(undefined)
    if (id) notify('正在编辑所选分镜，修改会自动保留')
  }
  const publish = (all: boolean) => {
    if (all && trial && board.focusShot) {
      fail('正在试姿。要改原镜请应用姿态，要保留备选请复制此镜，也可以取消后导出原组。')
      return
    }
    posting.current = undefined
    resetError()
    group(all)
    rename(all ? activeBoard.shots![0].name + ' · ' + activeBoard.shots!.length + ' 镜' : selected.name)
  }
  const tryChange = (next: Trial, key?: EditKey) => {
    const time = Date.now()
    attempt((h) => h && record(h, next, key, time))
  }
  const change: Change = (input, key) => {
    const t =
      bindingDemo && (input.gear !== take.gear || input.pose !== take.pose || input.body !== take.body)
        ? syncGrip(rigs[input.body], input, input.body !== take.body)
        : input
    if (sameTake(take, t)) return
    const group = slider.current ?? key
    const next = { ...selected, take: t }
    if (trial && applicable(trial)) {
      // Optics and lighting remain cancellable while auditioning a card.
      if (
        productionDemo ||
        (t.body === take.body && t.pose === take.pose && t.gear === take.gear && t.seat === take.seat)
      ) {
        tryChange(
          {
            ...trial,
            version: next,
            manualLens: t.lens === take.lens ? trial.manualLens : t.lens,
          },
          group,
        )
        return
      }
      commit(next, group, true)
      return
    }
    commit(next, group)
  }
  const accept = () => {
    if (trial && applicable(trial)) commit(selected)
  }
  const step = (redo: boolean) => {
    const go = redo ? forward : backward
    if (previews) {
      const next = go(previews)
      attempt(next)
      if (next !== previews) rememberMix(next.now.options)
    } else setHistory(go)
  }
  const undo = () => step(false)
  const redo = () => step(true)
  const resetTake = () => {
    if (trial) {
      tryChange({
        ...trial,
        version: { ...trial.version, take: trial.version.original },
        options: whole,
        noMatch: false,
        manualLens: undefined,
      })
      rememberMix(whole)
    } else {
      commit({ ...now, take: original })
    }
  }
  const resetLens = () => change({ ...take, lens: original.lens })
  const canReset = trial
    ? !sameTake(trial.version.take, trial.version.original) ||
      !applicable(trial) ||
      (Object.keys(whole) as (keyof Blend)[]).some((k) => mix[k] !== whole[k])
    : !sameTake(take, original)
  const shortcutKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      dialog ||
      browsing ||
      document.querySelector('dialog[open]') ||
      working ||
      e.defaultPrevented ||
      e.isComposing ||
      (e.target instanceof HTMLElement &&
        (e.target.isContentEditable ||
          e.target.matches('textarea,input:not([type="range"],[type="checkbox"],[type="radio"])')))
    )
      return
    const shortcut = (e.metaKey || e.ctrlKey) && !e.altKey
    const letter = e.key.toLowerCase()
    if (shortcut && (letter === 'z' || letter === 'y')) {
      e.preventDefault()
      if (e.shiftKey || letter === 'y') redo()
      else undo()
    } else if (e.target instanceof HTMLSelectElement) return
    else if (e.key === 'Escape') {
      if (trial) attempt(undefined)
      else if (joints) bones(false)
      else if (hideBoth) {
        hideL(false)
        hideR(window.innerWidth <= 880)
      }
    } else if (e.key === 'Enter' && trial && !(e.target instanceof HTMLButtonElement)) accept()
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => shortcutKey(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const sample = (version: Version, base: Base, options: Blend, previous?: Trial): Trial => {
    const active = rigs[now.take.body]
    const noMatch = !active.matches(base.asset, options.part, options.mirror)
    const sampled = noMatch
      ? now.take
      : tryPose(active, now.take, base, options, base.guide && rigs[base.guide.body])
    const staged = bindingDemo
      ? syncGrip(active, sampled, options.mirror || !!(base.guide && base.guide.body !== now.take.body))
      : sampled
    const manualLens = previous?.options.framing === options.framing ? previous.manualLens : undefined
    return {
      base,
      options,
      manualLens,
      noMatch,
      version: {
        ...version,
        take: {
          ...staged,
          lens: manualLens ?? staged.lens,
          light: previous?.version.take.light ?? staged.light,
        },
      },
    }
  }
  const alter = (options: Blend) => {
    rememberMix(options)
    if (trial)
      tryChange(
        sample(trial.version, trial.base, options, trial),
        slider.current ?? (trial.options.amount === options.amount ? undefined : 'mix'),
      )
  }
  const choose = (a: Card) => {
    if (!('builtin' in a) && a.kind === 'image') {
      resetError()
      recall(a)
      return
    }
    void run('载入姿态…', async () => {
      const base = 'builtin' in a ? readBuiltin(a.builtin) : await getPose(a)
      if (base.guide) await data.ensure(base.guide.body)
      const original = originalPose(rigs, base, now.take)
      const version = { name: a.title, description: a.description, assetID: a.id, take: original, original }
      attempt(start(sample(version, base, requested.current)))
      setTab('pose')
    })
  }
  const chooseLinkedAsset = useEffectEvent((a: Card) => {
    const own = !('builtin' in a)
    switchTo(own && a.kind === 'image')
    if (!own || a.kind === 'pose') showBuiltin(!own)
    choose(a)
  })
  const switchBody = (id: Body) =>
    void run('载入素体…', async () => {
      change(retarget(rig, await data.ensure(id), take))
      setTab('pose')
    })
  const loadTool = useEffectEvent(
    (tool: NonNullable<ReturnType<typeof accessory>>, side: 'left' | 'right') => {
      if (tool.type === 'hand') {
        change((bindingDemo ? selectItem : put)(rig, take, side, tool.kind))
        setGearSide(side)
        select(side === 'left' ? 'leftHand' : 'rightHand')
        setTab('gear')
      } else if (tool.type === 'support') {
        change({ ...take, seat: seat(tool.kind) })
        setTab('gear')
      } else {
        switchBody(tool.kind)
      }
    },
  )
  useEffect(() => {
    if (!picked) return
    const preset = poseCard(picked)
    const tool = accessory(picked)
    if (preset || tool) {
      if (preset) chooseLinkedAsset(preset)
      else if (tool) loadTool(tool, hand)
      navigate(posePath(canvas.id), { replace: true })
      return
    }
    let active = true
    void read<Asset>('/assets/' + encodeURIComponent(picked)).then(
      (a) => {
        if (!active) return
        chooseLinkedAsset(a)
        navigate(posePath(canvas.id), { replace: true })
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [picked, hand, canvas.id, navigate])
  const mirror = () => {
    if (trial) {
      tryChange(sample(trial.version, trial.base, { ...trial.options, mirror: !trial.options.mirror }, trial))
      return
    }
    const base = { title: now.name, description: now.description, asset: rig.asset(take.pose), guide: take }
    change(tryPose(rig, take, base, { ...whole, mirror: true, framing: false }))
  }
  const use = (version: Take, kind: Use) => {
    switch (kind) {
      case 'all':
        commit({
          take: version,
          original: version,
          name: source!.title,
          description: source!.description,
          assetID: source!.id,
          fromShot: true,
        })
        setTab('pose')
        break
      case 'pose':
        change({ ...take, pose: retarget(rigs[version.body], rig, version).pose })
        setTab('pose')
        break
      case 'light':
        change({ ...take, light: version.light })
        setTab('light')
        break
      case 'lens':
        change({ ...take, lens: version.lens })
        setTab('camera')
        break
    }
    recall(undefined)
    notify('已载入预演，可撤销')
  }
  const finish = (text: string) => {
    if (saving?.draft?.asPose) {
      showBuiltin(false)
      switchTo(false)
    }
    save(undefined)
    bump((n) => n + 1)
    notify(text)
  }
  const place = (native?: SourceFrame) =>
    void run('加入画布…', async () => {
      if (!source) return
      if (native) await createScene(canvas.id, source.title, nativeLayout(native))()
      else await toCanvas(canvas.id, source)
      navigate(canvasPath(canvas.id))
    })
  const toScene = () =>
    void run('创建独立场景…', async () => {
      if (!postName?.trim()) return
      posting.current ??= createScene(
        canvas.id,
        postName,
        grouped ? sequence(activeBoard.shots!, rigs) : studioObjects(take, rig),
      )
      await posting.current()
      // Exporting a candidate never applies it to the original shot.
      navigate(canvasPath(canvas.id))
    })
  const launchSave = (asPose: boolean) =>
    save({
      draft: { take, rig, asPose },
      name: selected.name + (asPose ? ' · 改' : ''),
      initialDescription: asPose ? selected.description : '',
    })
  const focus = () => {
    hideL(!hideBoth)
    hideR(!hideBoth || window.innerWidth <= 880)
  }
  return (
    <div className={'pr pr-desk' + (bindingDemo ? ' gr-desk' : '')}>
      <header className="pr-top pr-row">
        <div className="pr-brand">
          <Aperture />
          <h1>分镜预演</h1>
          <small>{badge}</small>
        </div>
        {(localCopy || data.otherCopy) && (
          <button
            className="pr-action pr-tab-copy"
            title={
              localCopy
                ? '另一页已修改共享草稿。本页改动仅保留至标签页关闭，可先收藏或加入画布。'
                : '另有一份本标签页副本。'
            }
            onClick={() => {
              sessionStorage.setItem(data.key + '.prefer', localCopy ? 'shared' : 'copy')
              location.reload()
            }}
          >
            {localCopy ? '本页副本 · 查看共享稿' : '回到本页副本'}
          </button>
        )}
        <div className="pr-divider" />
        <button className="pr-project" onClick={() => more(true)} title={canvas.project_name}>
          <span>{canvas.project_name}</span>
          <ChevronDown />
        </button>
        <div className="pr-grow" />
        <Link className="pr-flat pr-desktop" to={canvasPath(canvas.id)}>
          <Layers />
          画布
        </Link>
        <Link
          className="pr-flat pr-desktop"
          to={
            posePath(canvas.id) +
            '/assets?' +
            (browse ? 'kind=image&view=favorites' : builtin ? builtinPath : 'kind=pose')
          }
        >
          <Images />
          资产库
        </Link>
        <div className="pr-divider" />
        <button className="pr-action" onClick={() => launchSave(false)} disabled={!!working}>
          <Bookmark />
          收藏分镜
        </button>
        <button className="pr-key" onClick={() => publish(false)} disabled={!!working}>
          <Plus />
          加入画布
        </button>
      </header>
      <div
        className="pr-panes"
        aria-busy={!!working}
        inert={!!working}
        onPointerDownCapture={(e) => {
          slider.current =
            e.target instanceof HTMLInputElement && e.target.type === 'range' ? Symbol('range') : undefined
        }}
        onPointerUpCapture={() => {
          slider.current = undefined
        }}
        onPointerCancelCapture={() => {
          slider.current = undefined
        }}
        onLostPointerCapture={() => {
          slider.current = undefined
        }}
        onKeyDownCapture={() => {
          slider.current = undefined
        }}
      >
        <Library
          hidden={hideLeft || browsing}
          builtin={builtin}
          showBuiltin={showBuiltin}
          revision={sources}
          refresh={() => bump((n) => n + 1)}
          openAssets={openCatalog}
          importImage={() => importFile.current?.click()}
          showImages={browse}
          changeTab={switchTo}
          busy={!!working}
          error={fail}
          active={selected.assetID}
          choose={choose}
        />
        <View
          strip={
            bindingDemo && !hideBoth ? (
              <Strip
                board={board}
                rigs={rigs}
                add={() => sequenceEdit('add')}
                arrange={sequenceEdit}
                publish={() => publish(true)}
                browse={browseShot}
              />
            ) : null
          }
          {...{ rig, take, change, handle, undo, redo, hideLeft, hideRight, focus }}
          editJoints={joints}
          setHandle={select}
          original={original}
          before={!!timeline.past.length}
          after={!!timeline.future.length}
          canReset={canReset}
          canResetLens={(!trial || applicable(trial)) && !sameLens(take.lens, original.lens)}
          resetTake={resetTake}
          resetLens={resetLens}
          toggleJoints={() => bones(!joints)}
          name={
            trial && selected !== now
              ? '试用 · ' + selected.name
              : board.focusShot
                ? '第 ' +
                  (board.shots!.findIndex((s) => s.id === board.focusShot) + 1) +
                  ' 镜 · ' +
                  selected.name
                : selected.name
          }
          reference={ref}
          dismiss={() => pin(undefined)}
          left={() => {
            hideL(!hideLeft)
            if (hideLeft && window.innerWidth <= 880) hideR(true)
          }}
          right={() => {
            hideR(!hideRight)
            if (hideRight && window.innerWidth <= 880) hideL(true)
          }}
        />
        {!hideRight && (
          <Inspector
            {...{ tab, take, rig, change, handle, alter, mirror }}
            models={() => openCatalog(modelPath)}
            side={gearSide}
            pickSide={setGearSide}
            noMatch={!!trial?.noMatch}
            active={trial?.base.title ?? selected.name}
            description={trial?.base.description ?? selected.description}
            open={setTab}
            changeBody={switchBody}
            setHandle={select}
            editJoints={joints}
            toggle={() => bones(!joints)}
            save={() => launchSave(true)}
            mix={mix}
            isTrying={!!trial}
            done={accept}
            cancel={() => attempt(undefined)}
          />
        )}
      </div>
      {!dialog && (err || notice || working) && (
        <div className="pr-toast" role={err ? 'alert' : 'status'}>
          {err ? <CircleAlert /> : !working && <Check />}
          {err || working || notice}
          {!working && (
            <button
              className="pr-icon"
              aria-label="关闭通知"
              onClick={() => {
                fail('')
                notify('')
              }}
            >
              <X />
            </button>
          )}
        </div>
      )}
      <input
        hidden
        ref={importFile}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="上传图片参考"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) save({ name: f.name.replace(/\.[^.]*$/, ''), file: f })
          e.target.value = ''
        }}
      />
      {saving && <Save input={saving} close={() => save(undefined)} onDone={finish} />}
      {source && (
        <Recall
          key={source.id}
          asset={source}
          use={(v, k) =>
            void run('载入分镜…', async () => {
              if (k === 'all' || k === 'pose') await data.ensure(v.body)
              use(v, k)
            })
          }
          place={place}
          busy={!!working}
          problem={err}
          close={() => {
            resetError()
            recall(undefined)
          }}
          pin={() => {
            pin(source)
            recall(undefined)
          }}
        />
      )}
      {projects && <Projects current={canvas} close={() => more(false)} />}
      {postName !== undefined && (
        <Dialog
          name="加入画布"
          busy={!!working}
          close={() => {
            rename(undefined)
            fail('')
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              toScene()
            }}
          >
            {bindingDemo && !!board.shots?.length && (
              <div className="gr-ui">
                <div className="gr-ways">
                  <button
                    type="button"
                    disabled={!!posting.current || !!working}
                    aria-pressed={!grouped}
                    onClick={() => publish(false)}
                  >
                    当前一镜
                  </button>
                  <button
                    type="button"
                    disabled={!!posting.current || !!working}
                    aria-pressed={grouped}
                    onClick={() => publish(true)}
                  >
                    整组 · {board.shots.length} 镜
                  </button>
                </div>
              </div>
            )}
            <p>
              {grouped ? (
                '将已记录的 ' +
                board.shots?.length +
                ' 镜放入同一个 3D 场景，每隔 24 帧切换姿态、绑定、灯光与机位。未记录的草稿不在组内。'
              ) : (
                <>
                  在「{canvas.project_name}」创建独立 3D
                  场景，保留当前人物、道具、机位与灯光。原有分镜和策划保持不变。
                </>
              )}
            </p>
            <label>
              分镜名称
              <input
                autoFocus
                maxLength={50}
                value={postName}
                aria-label="分镜名称"
                disabled={!!posting.current || !!working}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            {err && (
              <p role="alert" className="pr-failure">
                {err}
              </p>
            )}
            <footer className="pr-row">
              <span className="pr-grow" />
              <button
                className="pr-action"
                type="button"
                disabled={!!working}
                onClick={() => {
                  rename(undefined)
                  resetError()
                }}
              >
                取消
              </button>
              <button className="pr-key" disabled={!postName.trim() || !!working}>
                {working || (posting.current ? '继续写入' : '创建并查看')}
                <ArrowUpRight />
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  )
}
