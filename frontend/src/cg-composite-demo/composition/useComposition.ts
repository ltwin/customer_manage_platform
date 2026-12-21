import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Vector3, type Object3D } from 'three'
import type { EvaluatedScene, ObjectUpdate, SceneObject } from '../../creative-scene/api.ts'
import type { WireOp } from '../../creative-scene/state/apply.ts'
import type { UndoStack } from '../../creative-scene/state/undo.ts'
import type { SceneSession } from '../../creative-scene/state/sync.ts'
import { newPrimitive } from '../../creative-scene/editing.ts'
import { lockedIn } from '../../creative-scene/objects/shadowBudget.ts'
import { worldOf } from '../../creative-scene/state/world.ts'
import { type Pt } from '../camera/match.ts'
import { captureChannelBForeground } from '../scene3dPasses.ts'
import { areaOf, asCanvas } from '../shotImages.ts'
import { canvasToPngBlob } from '../vfxCompositeMath.ts'
import type { SceneCompositeBridge } from '../vfxTypes.ts'
import {
  aimLight,
  changeDepth,
  resizeElement,
  drawSurface,
  fittedProxy,
  imageObject,
  lightAt,
  lightAngles,
  projectLight,
  proxyFor,
  studioObjects,
  surface,
  surfaces,
  toPosition,
  type Addition,
  type SurfaceKind,
} from './commands.ts'
import {
  type Composition,
  type CompositeResult,
  type UpdateComparison,
  createComposition,
  duplicateEntries,
  entryFor,
  effectiveObjects,
  normal,
  catcher,
  caster,
  appliesToImage,
  type Entry,
  type ElementImage,
  type LayerPass,
  type Source,
} from './document.ts'
import {
  floorAt,
  groundPoint,
  lensCamera,
  refitMask,
  fitSupport,
  pointOnCard,
  elementHeight,
  elementSize,
} from './geometry.ts'
import { supportAt } from './surfaces.ts'
import { CompositionHistory, type Direction } from './history.ts'
import { fileSource, elementImage, source, detectContacts } from './media.ts'
import { createCompositor, type ViewMode, type Split } from './renderer.ts'
import { sceneLights } from './light.ts'
import { lightChannels, type LightTarget } from './lightGroups.ts'
import { passGraph, planUpdates, eligible, linkSummary, inspectionKey, type SyncScope } from './passGraph.ts'
import { receipt, refreshLayers } from './refresh.ts'
import { isLightPass, planDelivery, type OutputMode } from './delivery.ts'
import { DEMO_SCENE_OBJ } from '../demoIds.ts'
import { starterMaterial } from '../demoSceneData.ts'
import { alignedNormal, reviseSubject } from './subject/normal.ts'
import { applyTool, withNormal } from './subject/tools.ts'
import { type Tool } from './subject/contract.ts'

import type { Inspection } from './proxy/fusion.ts'
import { componentID, duplicatePart, removePart, movedEntry, resetPlacement } from './proxy/component.ts'
import { solidPart, solids, type Solid } from './proxy/repair.ts'
import { activeRig, eyeFor, withPart, changePart } from './proxy/geometry.ts'
import { activePart } from './proxy/edit.ts'

export type ProxyWork = {
  free?: boolean
  owner: string
  part: number
  pin?: number
  radius: number
  opacity: number
  tool: 'check' | 'warp' | 'fixed' | 'push' | 'photo' | 'model' | 'reset' | 'trim' | 'split'
  view: Inspection | 'composite' | 'lights' | 'shadows' | 'guides'
}
const emptyObjects: SceneObject[] = []
type CaptureScope = {
  selection: boolean
  geometry: 'foreground' | 'all'
  strict: boolean
  lighting: boolean
  keepSelection: boolean
  shadow: boolean
  dof?: boolean
}
export type Draw = SurfaceKind | 'aim' | 'place' | 'protect' | 'restore' | 'contacts' | 'shade' | 'unshade'
export type SubjectTab = 'volume' | 'light' | 'normal' | 'assistant' | 'mesh'
export type MaskEdit = {
  source: Source
  image?: ElementImage
  id?: string
  align: boolean
  initial?: HTMLCanvasElement
}
type Options = {
  models?: Readonly<Record<string, import('../../creative-scene/models/cache.ts').SceneModel>>
  unavailable?: boolean
  scene?: EvaluatedScene | null
  bridge?: SceneCompositeBridge
  selected: string[]
  active?: SceneObject | null
  cameraId: string | null
  edit: (ops: WireOp[], label: string, options?: { merge?: string }) => unknown
  select: (ids: string[]) => void
  focus: () => void
  setCamera: (id: string | null) => void
  stop: () => void
  notify: (text: string, level?: 'error' | 'warning' | 'info') => void
  undo: UndoStack
  session: SceneSession
  framePart: (id: string) => void
  native: (id: string) => Object3D | null
}
export function useComposition(opts: Options) {
  const { bridge, scene, active, selected, edit, select, notify, undo, session } = opts
  const link = bridge?.composition
  const enabled = !!link
  const size = bridge?.size
  const objects = scene?.objects ?? emptyObjects
  const [doc, publish] = useState(() => link?.document ?? createComposition())
  const current = useRef(doc)
  const [history] = useState(() => new CompositionHistory())
  const [inspector, setInspector] = useState(!!link?.preview)
  const [preview, setPreview] = useState(!!link?.preview)
  const [sourceRequest, setSourceRequest] = useState<string>()
  function openSource() {
    if (!active) return
    openSubject('mesh')
    setSourceRequest(active.id)
  }
  const [proxySession, setProxySession] = useState<{
    owner: string
    mode: ViewMode
    preview: boolean
    tab?: SubjectTab
    inspector: boolean
  }>()
  const [chosen, pickPart] = useState<{ owner: string; index: number; id?: string }>()
  const [xray, setXray] = useState(false)
  const [reference, setReference] = useState(false)
  const [isolate, setIsolate] = useState(false)
  const [pip, setPip] = useState(true)
  const [mode, setMode] = useState<ViewMode>('composite')
  const [soloId, setSoloId] = useState<string>()
  const [brushTarget, setBrushTarget] = useState<{ object: string; light: string }>()
  const [target, setTarget] = useState<LightTarget>()
  const [approval, setApproval] = useState<string>()
  const [split, chooseSplit] = useState<Split>(doc.split ?? 'combined')
  const [scope, setScope] = useState<CaptureScope>({
    selection: true,
    geometry: 'foreground',
    strict: false,
    lighting: false,
    keepSelection: true,
    shadow: true,
  })
  const [platePlacement, setPlatePlacement] = useState<'front' | 'behind'>('behind')
  const [plateOpacity, setPlateOpacity] = useState(84)
  const [output, chooseOutput] = useState<OutputMode>('all')
  const emitters = useMemo(() => (enabled && scene ? sceneLights(scene) : []), [scene, enabled])
  const solo = useMemo(
    () =>
      soloId
        ? (lightChannels(doc, emitters, 'light').find((ch) => ch.id === soloId) ??
          lightChannels(doc, emitters, 'group').find((ch) => ch.id === soloId))
        : undefined,
    [emitters, doc, soloId],
  )
  const brushLight = brushTarget && brushTarget.object === active?.id ? brushTarget.light : undefined
  const channels = lightChannels(doc, emitters, split)
  const deliveryPlan = planDelivery(link?.previous ?? [], output, channels, target)
  const approvalKey = JSON.stringify(deliveryPlan.edited.map((p) => p.id))
  const allowEdited = approval === approvalKey
  function setSplit(value: Split) {
    chooseSplit(value)
    setTarget(undefined)
    setApproval(undefined)
  }
  function setOutput(value: OutputMode) {
    chooseOutput(value)
    setTarget(undefined)
    setApproval(undefined)
  }
  function selectTarget(next?: LightTarget) {
    setTarget(next)
    setApproval(undefined)
  }
  function inspectLight(key?: string, pass = false) {
    end()
    setSoloId(key)
    show(pass ? 'lights' : 'composite')
  }
  function protectLight(light?: string) {
    if (!active) return
    if (light && solo && !solo.lights.includes(light)) setSoloId(light)
    setBrushTarget(light ? { object: active.id, light } : undefined)
    start('shade')
  }
  const onlyShadows = output === 'shadows'
  const onlyLights = output === 'lights'
  const [workspace, setWorkspace] = useState<ProxyWork>()
  const [draw, setDraw] = useState<Draw>()
  const [points, setPoints] = useState<Pt[]>([])
  const [height, setHeight] = useState(1)
  const [radius, setRadius] = useState(3)
  const [mask, setMask] = useState<MaskEdit>()
  const [subjectPanel, setSubjectPanel] = useState<{ ids: string[]; tab: SubjectTab }>()
  const [review, setReview] = useState<{
    base: Composition
    document: Composition
    label: string
    returnMode?: ViewMode
  }>()
  const subjectTab =
    inspector &&
    subjectPanel &&
    subjectPanel.ids.every((id) => selected.includes(id)) &&
    subjectPanel.ids.length === selected.length
      ? subjectPanel.tab
      : undefined
  const reviewing = subjectTab && review?.base === doc ? review : undefined
  useEffect(() => {
    if (review && !reviewing) setReview(undefined)
  }, [review, reviewing])
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const [plate, setPlate] = useState<Source>()
  const [pendingSource, setPendingSource] = useState<{ id: string; source: Source }>()
  const available = useMemo(() => (enabled ? effectiveObjects(objects) : emptyObjects), [objects, enabled])
  const studioVisible = available.some((o) => {
    const e = doc.entries[o.id]
    return e?.role === 'surface' && e.flags.visible && o.primitive?.builtin !== 'ground@1'
  })
  const [menu, setMenu] = useState('')
  const abort = useRef<AbortController | null>(null)
  const work =
    workspace &&
    active?.id === workspace.owner &&
    selected.length === 1 &&
    opts.cameraId &&
    preview &&
    inspector &&
    activeRig(entryFor(doc, active.id)) &&
    !active.locked
      ? workspace
      : undefined
  useEffect(() => {
    if (workspace && !work) setWorkspace(undefined)
  }, [workspace, work])
  const panelOpen = !!mask || !!draw || !!reviewing || !!work
  const id = opts.cameraId ?? bridge?.initialCameraId
  const frame = useMemo(() => {
    if (!scene || !id || !size || !scene.objects.some((o) => o.camera && o.id === id)) return null
    return lensCamera(scene, id, Math.max(size.width, size.height))
  }, [scene, id, size])
  const [rebuild, setRebuild] = useState(false)
  const graph = useMemo(
    () => (scene && frame ? passGraph(scene, doc, frame) : undefined),
    [scene, doc, frame],
  )
  const updates = useMemo(
    () => (graph ? planUpdates(graph, link?.tracked ?? []) : []),
    [graph, link?.tracked],
  )
  const summary = linkSummary(updates.map((item) => item.pass))
  const engineChanged = summary.needRebuild
  const syncDefault =
    !engineChanged &&
    updates.length > 0 &&
    !onlyShadows &&
    !onlyLights &&
    (doc.split ?? 'combined') === split &&
    !rebuild
  const camera = frame?.camera
  const entry = active ? entryFor(doc, active.id) : undefined
  const locked = useMemo(() => lockedIn(enabled ? objects : emptyObjects), [objects, enabled])
  const measuredHeight = useMemo(
    () =>
      active && entry?.image ? elementHeight(entry.image, active, worldOf(objects)(active.id)) : undefined,
    [active, entry?.image, objects],
  )
  const cameraDepth =
    active && entry?.image?.floating && camera
      ? -new Vector3()
          .setFromMatrixPosition(worldOf(objects)(active.id))
          .applyMatrix4(camera.matrixWorldInverse).z
      : undefined
  const initial = useRef(false)
  const canProxy = (o?: SceneObject | null) =>
    !!(o && enabled && !doc.entries[o.id]?.proxyFor && appliesToImage(o) && !locked(o.id))
  const [referenceId, setReferenceId] = useState<string>()
  const editing = !!(
    proxySession &&
    active?.id === proxySession.owner &&
    canProxy(active) &&
    selected.length === 1 &&
    !locked(active.id) &&
    !opts.unavailable
  )
  const rig = entry?.subject?.rig
  const slot =
    chosen && active?.id === chosen.owner
      ? chosen.id
        ? rig?.parts.findIndex((p) => p.id === chosen.id)
        : chosen.index
      : undefined
  const partIndex =
    slot !== undefined && rig?.parts[slot] ? slot : (rig?.parts.findLastIndex((p) => p.enabled) ?? -1)
  const part = rig?.parts[partIndex]
  const links = active ? objects.filter((o) => doc.entries[o.id]?.proxyFor === active.id) : []
  const linked = editing
    ? (links.find((o) => o.id === referenceId) ?? (!entry?.image ? links[0] : undefined))
    : undefined
  const selectionID = linked
    ? locked(linked.id) || !linked.visible
      ? undefined
      : linked.id
    : editing && active && part?.enabled
      ? componentID(active.id, part, partIndex)
      : undefined
  function chooseLink(id: string) {
    setReferenceId(id)
    setIsolate(false)
    opts.focus()
  }
  function bindReference(id: string) {
    if (!active || !entry || !canProxy(active) || locked(id) || id === active.id) return
    const target = entryFor(doc, id)
    if (target.image || target.proxyFor || objects.some((o) => doc.entries[o.id]?.proxyFor === id)) return
    const entries = { ...doc.entries }
    entries[id] = { ...target, flags: { ...caster }, beforeLink: target.flags, proxyFor: active.id }
    entries[active.id] = {
      ...entry,
      priorSource: entry.subject?.proxyMode === 'linked' ? entry.priorSource : entry.subject?.proxyMode,
      subject: { ...entry.subject, proxyMode: 'linked' },
    }
    modify({ entries }, '引用场景物件投影')
    chooseLink(id)
    inspect('guides')
  }
  function unlinkReference(id: string) {
    const target = doc.entries[id],
      owner = target?.proxyFor
    if (!owner || locked(id) || locked(owner) || target.fittedProxy) return
    const ownerEntry = entryFor(doc, owner)
    const entries = {
      ...doc.entries,
      [id]: {
        ...target,
        proxyFor: undefined,
        flags: target.beforeLink ?? target.flags,
        beforeLink: undefined,
      },
    }
    if (
      ownerEntry.subject?.proxyMode === 'linked' &&
      !objects.some((o) => entries[o.id]?.proxyFor === owner && !entries[o.id]?.fittedProxy)
    )
      entries[owner] = {
        ...ownerEntry,
        priorSource: undefined,
        subject: { ...ownerEntry.subject, proxyMode: ownerEntry.priorSource },
      }
    modify({ entries }, '解除场景代理引用')
    setReferenceId(undefined)
    opts.focus()
  }
  function addNativeComponent(item: Addition) {
    if (!active || locked(active.id)) return
    if (!edit([{ op: 'add_objects', objects: [item.object] }], '创建代理部件')) return
    save({ ...current.current, entries: { ...current.current.entries, [item.object.id]: item.entry! } })
    chooseLink(item.object.id)
    inspect('guides')
  }
  function addFitted() {
    if (!active || !entry?.image || !entry.subject?.shape || entry.subject.proxyMode !== 'volume') return
    const link = links.find((o) => doc.entries[o.id]?.fittedProxy)
    if (link) chooseLink(link.id)
    else addNativeComponent(fittedProxy(objects, active, entry))
  }
  const activeView =
    !!bridge &&
    !!opts.cameraId &&
    preview &&
    (!editing || mode !== 'guides' || !!work || !!reviewing || !!draw)
  useEffect(() => {
    if (proxySession && !editing) {
      setProxySession(undefined)
      setMode(proxySession.mode)
      setPreview(proxySession.preview)
      setIsolate(false)
    }
  }, [editing, proxySession])
  function choosePart(index: number, owner = active?.id) {
    setReferenceId(undefined)
    if (owner) pickPart({ index, owner, id: current.current.entries[owner]?.subject?.rig?.parts[index]?.id })
    opts.focus()
  }
  function enterProxy(owner = active?.id, index?: number, linkedId?: string) {
    if (!owner || !canProxy(objects.find((o) => o.id === owner)) || opts.unavailable) return
    opts.stop()
    end()
    if (!editing || owner !== active?.id) {
      setProxySession({
        owner,
        mode: proxySession?.mode ?? mode,
        preview: proxySession?.preview ?? preview,
        tab: proxySession?.tab ?? subjectTab,
        inspector: proxySession?.inspector ?? inspector,
      })
      setMode('guides')
      setPreview(true)
      setIsolate(false)
    }
    select([owner])
    choosePart(index ?? (chosen?.owner === owner ? partIndex : -1), owner)
    const sourceMode = doc.entries[owner]?.subject?.proxyMode
    if (linkedId) chooseLink(linkedId)
    else if (index === undefined && sourceMode !== 'mesh')
      setReferenceId(
        objects.find(
          (o) =>
            doc.entries[o.id]?.proxyFor === owner &&
            !!doc.entries[o.id].fittedProxy === (sourceMode === 'volume'),
        )?.id,
      )
    setSubjectPanel({ ids: [owner], tab: 'mesh' })
    setInspector(true)
  }
  function exitProxy() {
    if (!proxySession) return
    end()
    setMode(proxySession.mode)
    setPreview(proxySession.preview)
    setInspector(proxySession.inspector)
    setSubjectPanel(proxySession.tab ? { ids: [proxySession.owner], tab: proxySession.tab } : undefined)
    setProxySession(undefined)
    setIsolate(false)
  }
  function componentAction(action: 'delete' | 'duplicate' | 'reset' | 'hide') {
    if (linked) return notify('引用物件可在物体模式编辑，或在代理面板解除关联')
    if (!editing || !part || !active || !rig || part.locked)
      return notify('请选择未锁定的代理部件', 'warning')
    if (action === 'hide' && part.enabled && rig.parts.filter((p) => p.enabled).length === 1)
      return notify('需要保留一个部件。可用「启用模型代理」停用整体。')
    patch(
      [active.id],
      (e) => {
        if (action === 'delete') return removePart(e, partIndex)
        if (action === 'duplicate') return duplicatePart(e, partIndex)
        return changePart(
          e,
          partIndex,
          action === 'hide' ? (p) => ({ ...p, enabled: !p.enabled }) : resetPlacement,
        )
      },
      { delete: '移除代理部件', duplicate: '复制代理部件', reset: '重置代理变换', hide: '切换代理部件' }[
        action
      ],
    )
    choosePart(action === 'duplicate' ? rig.parts.length : action === 'delete' ? -1 : partIndex)
  }
  function addSolid(kind: Solid) {
    if (!active || locked(active.id)) return
    if (!entry?.image) {
      const object = newPrimitive(kind + '@1', [0, 0, 0], objects)
      object.name = active.name + ' · ' + solids[kind] + '代理'
      object.parent_id = active.id
      return addNativeComponent({
        object,
        entry: { role: 'surface', flags: { ...caster }, proxyFor: active.id },
      })
    }
    const p = solidPart(kind, entry.image.bounds, !rig)
    patch(
      [active.id],
      (e) => withPart(e, p, eyeFor(objects, active.id, camera), true),
      '添加' + solids[kind] + '代理',
    )
    choosePart(rig?.parts.length ?? 0)
    inspect('guides')
  }
  const [componentRevision, restoreComponent] = useState(0)
  function commitPart(t: import('../../creative-scene/transform/modal.ts').LocalTransform) {
    if (!editing || !active || !t.id.startsWith('proxy:')) return
    try {
      patch([active.id], (e) => movedEntry(e, active, t), '变换代理部件')
    } catch (error) {
      fail(error)
      restoreComponent((n) => n + 1)
    }
  }
  function inspect(next: ViewMode) {
    setPreview(true)
    setMode(next)
    opts.focus()
  }
  const blocked = !!busy || !!mask
  const sky = scene?.environment.sky.kind
  const hasSun = sky === 'procedural' || sky === 'physical'
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abort.current?.abort()
    }
  }, [])
  useEffect(() => {
    if (!bridge?.plateUrl) return
    let live = true
    void asCanvas(bridge.plateUrl)
      .then((c) => {
        if (live) setPlate(source(c, '底图元素'))
      })
      .catch(() => {
        if (live) setProblem('无法读取 2D 底图')
      })
    return () => {
      live = false
    }
  }, [bridge?.plateUrl])
  useEffect(() => {
    if (!enabled) return
    return session.observe({
      queued(intent) {
        if (!intent.step) history.branch()
      },
    })
  }, [history, enabled, session])
  useEffect(() => {
    if (!link || !scene || initial.current || !opts.cameraId) return
    initial.current = true
    if (link.focusId && objects.some((o) => o.id === link.focusId)) select([link.focusId])
  }, [scene, link, opts.cameraId, select, objects])
  function save(next: Composition) {
    current.current = next
    publish(next)
    link?.save(next)
  }
  function change(next: Composition, label: string, merge?: string) {
    if (!link) return
    history.push(undo.allocateOrder(), current.current, next, label, merge)
    undo.clearRedo()
    save(next)
  }
  function step(direction: Direction) {
    const taken = history.turn(direction, current.current)
    if (taken) {
      save(taken.next)
      notify((direction === 'undo' ? '已撤销' : '已重做') + ' · ' + taken.label)
    }
  }
  function modify(next: Partial<Composition>, label: string, merge?: string) {
    change({ ...current.current, ...next }, label, merge)
  }
  function patch(ids: string[], fn: (old: Entry, id: string) => Entry, label: string, merge?: string) {
    const entries = { ...current.current.entries }
    let changed = false
    for (const id of ids) {
      if (locked(id)) continue
      const before = entryFor(current.current, id)
      const after = fn(before, id)
      if (after !== before) {
        entries[id] = after
        changed = true
      }
    }
    if (!changed) return notify('请先选择未锁定的物件', 'warning')
    modify({ entries }, label, merge)
  }
  function copy(mapping: Map<string, string>) {
    if (link) save(duplicateEntries(current.current, mapping))
  }
  function show(next: ViewMode = 'composite', force = false) {
    if (!force && !opts.cameraId) {
      inspect(next)
      return
    }
    setWorkspace(undefined)
    if (!id || !camera) {
      notify('请先选择可用的场景摄像机', 'warning')
      return
    }
    opts.stop()
    setPreview(true)
    if (opts.cameraId !== id) opts.setCamera(id)
    setMode(next)
  }
  function editProxy(tool: ProxyWork['tool'] = 'check', part?: number, view?: ProxyWork['view']) {
    const rig = entry && activeRig(entry)
    if (!active || !camera || !rig || locked(active.id)) return
    end()
    show('composite', true)
    setInspector(true)
    setWorkspace({
      owner: active.id,
      free: !opts.cameraId,
      part: activePart(rig, part ?? work?.part),
      tool,
      radius: tool === 'photo' ? 0.07 : 0.16,
      opacity: 1,
      view: view ?? (tool === 'photo' || tool === 'model' || tool === 'reset' ? 'influence' : 'alignment'),
    })
  }
  function end() {
    if (reviewing?.returnMode) setMode(reviewing.returnMode)
    if (work) {
      choosePart(work.part)
      if (editing) setMode('guides')
      if (work.free) opts.setCamera(null)
    }
    setWorkspace(undefined)
    setReview(undefined)
    setDraw(undefined)
    setPoints([])
    setMenu('')
    setMask(undefined)
    opts.focus()
  }
  function openSubject(tab?: SubjectTab, ids = selected) {
    end()
    setSubjectPanel(tab ? { ids, tab } : undefined)
    if (tab) {
      setInspector(true)
      if (!activeView && !editing && opts.cameraId) show()
    }
  }
  function subjectTool(tool: Tool, label: string, merge?: string) {
    const target = tool.args.subject
    try {
      patch(
        [target],
        (entry) => applyTool(entry, tool, tool.name === 'set_light' ? tool.args.light : undefined),
        label,
        merge && target + ':' + merge,
      )
    } catch (e) {
      fail(e)
    }
  }
  function reset() {
    end()
    setPreview(false)
    setSoloId(undefined)
  }
  function start(tool: Draw) {
    if (!camera) return
    end()
    show(
      tool === 'contacts'
        ? 'guides'
        : (tool === 'shade' || tool === 'unshade') && mode === 'lights'
          ? 'lights'
          : 'composite',
      true,
    )
    setDraw(tool)
  }
  function submit(items: Addition[], label: string, extra: WireOp[] = []) {
    if (!link || !items.length) return
    if (!edit([...extra, { op: 'add_objects', objects: items.map((i) => i.object) }], label)) return
    const entries = { ...current.current.entries }
    for (const item of items) if (item.entry) entries[item.object.id] = item.entry
    save({ ...current.current, entries })
    const ids = items.map((i) => i.object.id)
    select(ids)
    setInspector(true)
    end()
    show()
    notify(label)
    return ids
  }
  function update(update: ObjectUpdate, label: string, merge?: string) {
    if (locked(update.object_id)) return notify('请先解锁物件', 'warning')
    edit([{ op: 'update_objects', updates: [update] }], label, { merge })
  }
  function setDirection(azimuth: number, elevation: number) {
    if (!active?.light) return
    update(aimLight(objects, active, azimuth, elevation), '调整灯光方向', 'direction:' + active.id)
  }
  function makeGround() {
    const floor = available.find((o) => o.primitive?.builtin === 'ground@1')
    if (floor) {
      select([floor.id])
      setInspector(true)
      show()
      setMenu('')
      if (entryFor(doc, floor.id).flags.visible)
        patch([floor.id], (e) => ({ ...e, role: 'surface', flags: catcher }), '设为接影地面')
      else notify('已选择场景中的接影地面')
      return
    }
    submit([surface(objects, 'ground')], '建立接影地面')
  }
  function studio() {
    if (!camera) return
    const floor = available.find((o) => o.primitive?.builtin === 'ground@1')
    const additions = studioObjects(objects, camera, !!floor)
    // Hide just the untouched starter for the empty canvas template.
    const starter = objects.find((o) => o.id === DEMO_SCENE_OBJ.starter)
    const shape = starter?.primitive?.params
    const hide =
      starter &&
      starter.visible &&
      !starter.locked &&
      !starter.parent_id &&
      JSON.stringify(starter.material_slots) === JSON.stringify(starterMaterial()) &&
      !doc.entries[starter.id] &&
      starter.name === '构图方块' &&
      !bridge?.workspace.bindings[starter.id] &&
      !objects.some((child) => child.parent_id === starter.id) &&
      starter.primitive?.builtin === 'box@1' &&
      shape?.width === 0.72 &&
      shape.height === 0.72 &&
      shape.depth === 0.72 &&
      starter.transform.position.every((n) => !n) &&
      starter.transform.scale.every((n) => n === 1) &&
      starter.transform.rotation.every((n, i) => n === (i === 3 ? 1 : 0))
    const extra: WireOp[] = hide
      ? [{ op: 'update_objects', updates: [{ object_id: starter.id, visible: false }] }]
      : []
    const added = submit(additions, '搭建影棚', extra)
    if (!added) return
    if (floor && !entryFor(doc, floor.id).flags.visible) {
      patch([floor.id], (e) => ({ ...e, role: 'surface', flags: { ...normal, cast: false } }), '显示棚景地面')
    }
    select([additions[0].object.id])
    return added
  }
  function addLight(type: NonNullable<SceneObject['light']>['type']) {
    if (camera) submit([lightAt(objects, camera, type)], '添加场景灯光')
  }
  function addProxy(kind: SurfaceKind) {
    if (!active || locked(active.id)) return
    submit([proxyFor(objects, active, kind, entry?.image)], '添加联动投影代理')
  }
  function moveProxy() {
    if (!active || !entry?.image || locked(active.id)) return
    const child = objects.find(
      (o) => doc.entries[o.id]?.fittedProxy && doc.entries[o.id]?.proxyFor === active.id,
    )
    try {
      if (child) {
        select([child.id])
        end()
        if (!child.visible) notify('代理已隐藏，可在大纲开启显示', 'warning')
      } else submit([fittedProxy(objects, active, entry)], '建立联动体积代理')
      show('guides')
    } catch (err) {
      fail(err)
    }
  }
  function addElement(images: ElementImage[], align = false, light = false, sample?: HTMLCanvasElement) {
    if (!camera) return
    const items: Addition[] = []
    const existing = objects.filter((o) => doc.entries[o.id]?.image && o.visible).length
    for (const [i, image] of images.entries()) {
      const addition = imageObject(
        [...objects, ...items.map((item) => item.object)],
        camera,
        image,
        align,
        i,
        images.length,
      )
      if (existing > 0 && images.length === 1 && !align) {
        const foot = floorAt(camera, [0.7, 0.3, 0.81, 0.19][(existing - 1) % 4], 0.86)
        if (foot) addition.object.transform.position = [foot.x, 0, foot.z]
      }
      if (sample) {
        const item = addition.object.id
        const mapped = withNormal(
          addition.entry!,
          alignedNormal(image, sample, 'nb3', 'NB3 · 实测样片 · JPEG').map,
        )
        addition.entry = applyTool(mapped, { name: 'fit_volume', args: { subject: item } })
      } else if (light) {
        addition.entry = applyTool(addition.entry!, {
          name: 'set_normals',
          args: { subject: addition.object.id, source: 'silhouette' },
        })
      }
      items.push(addition)
    }
    const ids = submit(
      items,
      light
        ? '原位保留底图，勾选灯光即可补光'
        : align
          ? '建立原位遮挡'
          : '添加 ' + items.length + ' 个图像元素',
    )
    if ((light || sample) && items.length === 1)
      openSubject(
        'light',
        items.map((s) => s.object.id),
      )
    return ids
  }
  async function sampleSubject() {
    if (busy) return
    setBusy('读取本机素材…')
    try {
      const [pixels, map] = await Promise.all(
        ['subject-bottle', 'subject-bottle-normal'].map((name) =>
          asCanvas('/cg-demo-assets/' + name + '.png'),
        ),
      )
      if (mounted.current) addElement([elementImage(source(pixels, 'LUNE'))], false, false, map)
    } catch (err) {
      fail(err)
    } finally {
      setBusy('')
    }
  }
  function fail(error: unknown) {
    notify(error instanceof Error ? error.message : '操作失败，请重试', 'error')
  }
  async function importImages(files: File[]) {
    if (!files.length || busy) return
    setBusy('读取素材…')
    try {
      const images = []
      for (const file of files) images.push(elementImage(await fileSource(file)))
      if (mounted.current) addElement(images)
    } catch (err) {
      fail(err)
    } finally {
      setBusy('')
    }
  }
  async function openFile(file: File) {
    if (busy) return
    setBusy('读取原图…')
    try {
      const asset = await fileSource(file)
      if (mounted.current) extract(asset, undefined, false)
    } catch (err) {
      fail(err)
    } finally {
      setBusy('')
    }
  }
  async function readLayer(id: string, name: string) {
    const layer = link?.layers?.find((l) => l.id === id)
    if (!link?.captureLayer || !layer) throw Error('来源图层已移除，保留上次快照')
    const existing = Object.values(doc.entries).find(
      (e) => e.image?.source.fromLayer === id && e.image.source.layerVersion === layer.version,
    )
    if (existing?.image) return existing.image.source
    const pixels = await asCanvas(await link.captureLayer(id))
    return { ...source(pixels, name, id), layerVersion: layer.version }
  }
  async function refreshSource(file?: File) {
    const image = entry?.image
    if (!image || !active || busy) return
    setBusy('读取新版素材…')
    try {
      const next = file
        ? await fileSource(file)
        : await readLayer(image.source.fromLayer!, image.source.title)
      if (mounted.current) {
        elementImage(next, image.mask)
        setPendingSource({ id: active.id, source: next })
      }
    } catch (err) {
      fail(err)
    } finally {
      setBusy('')
    }
  }
  function acceptSource(shared: boolean) {
    if (!pendingSource || !active || !entry?.image || pendingSource.id !== active.id) return
    const { source } = pendingSource
    const ids = shared
      ? objects.filter((o) => doc.entries[o.id]?.image?.source.id === entry.image!.source.id).map((o) => o.id)
      : [active.id]
    try {
      if (ids.some(locked)) throw Error('同源元素已锁定，可以仅更新当前物件')
      patch(
        ids,
        (old, id) => {
          const object = objects.find((o) => o.id === id)!
          const previous = old.image!
          const next = elementImage(source, previous.mask)
          return reviseSubject(old, trimmedImage(previous, next, object))
        },
        shared ? '更新同源素材' : '更新当前素材',
      )
      setPendingSource(undefined)
      opts.focus()
    } catch (err) {
      fail(err)
    }
  }
  function trimmedImage(previous: ElementImage, next: ElementImage, o: SceneObject): ElementImage {
    const image = { ...next, aligned: previous.aligned, floating: previous.floating }
    image.registration = refitMask({ ...previous, fitted: undefined }, next, o)
    if (previous.fitted) image.fitted = refitMask(previous, next, o)
    return image
  }
  async function fromLayer(id: string, name: string, isolate = false) {
    if (!link?.captureLayer) return
    setBusy('读取图层…')
    try {
      const asset = await readLayer(id, name)
      if (mounted.current) {
        if (isolate) extract(asset, undefined, false)
        else addElement([elementImage(asset)])
      }
    } catch (err) {
      fail(err)
    } finally {
      setBusy('')
    }
  }
  function extract(
    asset = plate,
    initial?: HTMLCanvasElement,
    align = asset === plate && doc.background === 'plate' && !studioVisible,
  ) {
    if (!asset) return
    end()
    show()
    setMask({ source: asset, initial, align })
  }
  function refine() {
    const image = entry?.image
    if (!active || !image) return
    end()
    show()
    setMask({ source: image.source, image, id: active.id, align: false, initial: image.mask })
  }
  function applyMask(images: ElementImage[], aligned: boolean, light = false) {
    if (!mask || !camera) return
    if (!mask.id) {
      addElement(images, aligned, light)
      return
    }
    const o = objects.find((o) => o.id === mask.id)
    if (!o) throw Error('原物件已被移除')
    const old = entryFor(doc, o.id).image
    if (!old) throw Error('缺少图像来源')
    const image = trimmedImage(old, images[0], o)
    patch([o.id], (v) => reviseSubject(v, image), '修整元素蒙版')
    end()
  }
  function setDepth(meters: number) {
    if (!camera || !active) return
    const transform = changeDepth(objects, active, camera, meters)
    if (!transform) return notify('请指定相机有效范围内的深度', 'warning')
    update({ object_id: active.id, transform }, '原位调整遮挡深度')
    opts.focus()
  }
  function resize(meters: number) {
    if (!active || !entry?.image) return
    const transform = resizeElement(objects, active, entry.image, meters)
    if (!transform) return notify('高度超出可用范围', 'warning')
    update({ object_id: active.id, transform }, '按实物高度缩放')
    opts.focus()
  }
  function alignContacts(contacts?: Pt[]) {
    if (!active || !entry?.image || !camera) return
    const original = entry.image
    const fitted = contacts
      ? fitSupport(original, active, camera, worldOf(objects)(active.id), contacts)
      : undefined
    if (contacts && !fitted) throw Error('支撑点无法与当前落点贴合，请选择靠近同一支撑面的两个点')
    patch([active.id], (e) => ({ ...e, image: { ...original, fitted } }), '校准支撑点')
  }
  function fit() {
    if (!entry?.image) return
    const contacts = detectContacts(entry.image)
    if (!contacts) return start('contacts')
    try {
      alignContacts(contacts)
    } catch {
      start('contacts')
    }
  }
  function imagePoint(pt: Pt) {
    if (!camera || !active || !entry?.image) return
    const uv = pointOnCard(camera, active, entry.image, worldOf(objects)(active.id), pt)
    return uv && { x: uv.x, y: 1 - uv.y }
  }
  function clickPoint(pt: Pt) {
    if (!draw || !camera) return
    if (draw === 'shade' || draw === 'unshade') return
    const next = [...points, pt]
    try {
      const count = draw === 'place' || draw === 'ground' ? 1 : draw === 'aim' || draw === 'contacts' ? 2 : 3
      if (next.length < count) {
        if (!points.length && draw !== 'contacts') groundPoint(camera, pt)
        return setPoints(next)
      }
      if (draw === 'aim') {
        const { azimuth, elevation } = projectLight(camera, next[0], next[1], height)
        if (active?.light && active.light.type !== 'point') setDirection(azimuth, elevation)
        else {
          const item = lightAt(objects, camera, 'directional')
          const direction = aimLight([...objects, item.object], item.object, azimuth, elevation)
          item.object.transform = direction.transform!
          submit([item], '按原片影子添加平行光')
        }
      } else if (draw === 'contacts' && entry?.image && active) {
        const matrix = worldOf(objects)(active.id)
        const picked = next.map((p) => pointOnCard(camera, active, entry.image!, matrix, p))
        if (!picked[0] || !picked[1]) throw Error('请在图像平面上点选两个支撑点')
        alignContacts([picked[0], picked[1]])
      } else if (draw === 'place' && active) {
        const target =
          (scene ? supportAt(scene, doc, camera, pt, active.id, opts.native) : null) ??
          groundPoint(camera, pt)
        const anchor = entry?.image ? elementSize(entry.image, active).base : new Vector3()
        const origin = anchor.applyMatrix4(worldOf(objects)(active.id))
        update({ object_id: active.id, transform: toPosition(objects, active, target, origin) }, '移动到落点')
      } else if (draw !== 'contacts' && draw !== 'place' && draw !== 'protect' && draw !== 'restore') {
        submit([drawSurface(objects, camera, draw, next)], '绘制' + surfaces[draw])
      }
      end()
    } catch (err) {
      setPoints([])
      fail(err)
    }
  }
  async function transfer(label: string, action: () => Promise<void>) {
    if (busy || !link) return
    if (session.hasUnsaved()) return notify('请等待场景保存完成', 'warning')
    end()
    opts.stop()
    setBusy(label)
    try {
      await action()
    } catch (err) {
      fail(err)
    } finally {
      if (mounted.current) setBusy('')
    }
  }
  type RenderRequest = { signal: AbortSignal; check: () => void }

  // Keep a report even when leaving via a guide, a single render or the editor close button.
  // This only publishes input versions. It never renders or writes to the image document.
  useLayoutEffect(() => {
    if (!graph || !link?.inspect) return
    link.inspect(
      Object.fromEntries(
        updates.map(({ pass, inputs }) => [inspectionKey(pass.key, pass.receipt!.split), inputs]),
      ),
    )
  }, [graph, updates, link])
  function backToImage() {
    bridge?.onSwitchTo2D()
  }
  async function deliver(result: Parameters<NonNullable<typeof link>['commit']>[0], request?: RenderRequest) {
    if (!link) return
    request?.check()
    if (!request) {
      link.commit(result)
      return
    }
    return await new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('等候图层写入超时，请先核实图层记录')), 120000)
      result.settled = (out) => {
        clearTimeout(timer)
        if ('error' in out) reject(out.error)
        else resolve(out.ids)
      }
      link.commit(result)
    })
  }

  // Use the same eligible passes, quality and resolution for comparison and publication.
  async function renderUpdates<T>(
    scope: SyncScope,
    request: RenderRequest | undefined,
    finish: (result: CompositeResult) => Promise<T>,
  ): Promise<T | undefined> {
    if (!link || !bridge) return
    const failUpdate = (message: string): undefined => {
      if (request) throw Error(message)
      link.reissue?.done?.({ error: Error(message) })
      notify(message, 'warning')
    }
    if (!scene || !graph || !id || !frame || !plate || busy || panelOpen || problem)
      return failUpdate(problem || '请先完成当前编辑并等待场景就绪')
    if (frame.width !== plate.pixels.width || frame.height !== plate.pixels.height)
      return failUpdate('当前机位画幅已改变，请先匹配照片或选择暂不同步')
    if (session.hasUnsaved()) return failUpdate('请等待 3D 场景保存后再同步')
    const only = typeof scope === 'object' ? scope.layer : undefined
    const reissue = only && link.reissue?.id === only ? link.reissue : undefined
    if (!reissue && engineChanged)
      return failUpdate('切换引擎会改变光照通道，请用「分层回传 2D」保留旧版并重新分层')
    const selected = reissue?.pass
      ? planUpdates(graph, [reissue.pass])
      : updates.filter((item) => eligible(item.pass, scope))
    if (reissue && selected[0]?.blocked) return failUpdate(selected[0].blocked)
    if (!reissue && only && !selected.length && !updates.some((i) => i.pass.id === only && !i.blocked))
      return failUpdate(updates.find((i) => i.pass.id === only)?.blocked ?? '请先核对图层')
    opts.stop()
    const controller = new AbortController()
    abort.current = controller
    const external = reissue?.signal ?? request?.signal
    const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal
    const check = () => signal.throwIfAborted()
    let comp: ReturnType<typeof createCompositor> | undefined
    try {
      if (reissue?.model) {
        const model = reissue.model
        const target = model.targetId ? scene.objects.find((o) => o.id === model.targetId) : undefined
        if (
          (model.targetId && !target) ||
          model.selected?.some((id) => !scene.objects.some((o) => o.id === id))
        )
          return failUpdate('原渲染的物件已移除，请重新选择渲染范围')
        if (!scene.objects.some((o) => o.id === model.cameraId && o.camera))
          return failUpdate('原渲染机位已移除，请重新选择机位')
        setBusy('重新渲染到新图层…')
        check()
        const payload = await captureChannelBForeground({
          scene,
          composition: doc,
          native: opts.native,
          models: opts.models ?? {},
          cameraId: model.cameraId,
          sceneId: model.sceneDocId,
          scope: model.scope,
          dofEnabled: model.dofEnabled,
          side: Math.max(frame.width, frame.height),
          separateShadow: reissue.shadow,
          target: target && { id: target.id, name: target.name },
          selected: model.selected && new Set(model.selected),
        })
        check()
        if (!mounted.current) throw Error('已退出场景')
        await bridge.onCommitChannelB({
          ...payload,
          reissue: {
            id: reissue.id,
            shadow: reissue.shadow,
            hide: reissue.hide,
            revision: link.revision,
            done: reissue.done,
          },
        })
        return
      }
      if (selected.length) {
        setBusy('渲染关联图层 · ' + selected.length + ' 层')
        await new Promise((r) => setTimeout(r, 34))
        check()
        comp = createCompositor()
      }
      const result = await refreshLayers(
        selected,
        (layout, keys) =>
          comp!.resolve(scene, id, doc, {
            models: opts.models,
            signal,
            progress: setBusy,
            side: Math.max(frame.width, frame.height),
            final: true,
            layeredLight: true,
            passKeys: keys,
            split: layout,
            native: opts.native,
            onlyLights: [...keys].every(isLightPass),
            onlyShadows: [...keys].every((key) => key.startsWith('cast:') || key.startsWith('contact:')),
          }),
        check,
        !!reissue,
      )
      const skipped = updates.filter((i) => i.changes.length && !eligible(i.pass, scope))
      result.sync.skipped = skipped.length
      result.sync.skippedHidden = skipped.filter((i) => i.pass.hidden).length
      comp?.dispose()
      comp = undefined
      check()
      return await finish({
        ...result,
        ...(reissue && {
          reissue: { id: reissue.id, hide: reissue.hide },
          sync: undefined,
          settled: reissue.done,
        }),
        document: doc,
        replace: [],
        revision: link.revision,
        onlyShadows: false,
      })
    } catch (err) {
      if (request) throw err
      reissue?.done?.({ error: err })
      if (!controller.signal.aborted) fail(err)
    } finally {
      comp?.dispose()
      abort.current = null
      setBusy('')
    }
  }
  function syncLinks(scope: SyncScope = 'visible', request?: RenderRequest) {
    return renderUpdates(scope, request, (result) => deliver(result, request))
  }
  async function compareLinks(read?: { signal?: AbortSignal }): Promise<UpdateComparison | undefined> {
    const signal = read ? (read.signal ?? new AbortController().signal) : undefined
    const request = signal ? { signal, check: () => signal.throwIfAborted() } : undefined
    return renderUpdates('visible', request, async (result) => {
      if (!link?.compare || !result.sync?.checked) throw Error('没有可预览的关联更新')
      setBusy('正在合成 2D 改前与改后…')
      const comparison = await link.compare(result)
      request?.check()
      abort.current?.signal.throwIfAborted()
      if (!mounted.current) throw Error('已退出场景')
      // Agent readback stays in the current editor. Only a human opens the comparison dialog.
      if (!request) {
        link.review?.(comparison)
        backToImage()
      }
      return comparison
    })
  }
  const openedRefresh = useRef(false)
  useEffect(() => {
    if (!link?.refresh || openedRefresh.current || !graph || !plate || session.hasUnsaved() || !opts.cameraId)
      return
    openedRefresh.current = true
    if (link.refresh === 'compare') void compareLinks()
    else void syncLinks(link.refresh)
  })
  async function outputLayers(
    output: 'all' | 'shadows' | 'lights',
    split: Split,
    request?: RenderRequest,
    selectedTarget?: LightTarget,
    approveEdits = false,
  ) {
    const onlyShadows = output === 'shadows',
      onlyLights = output === 'lights'
    const refuse = (message: string) => {
      if (request) throw Error(message)
      notify(message, 'warning')
      return undefined
    }
    if (!scene || !link || !frame || !graph || !id || busy || problem)
      return refuse(problem || '场景尚未就绪')
    if (!plate || frame.width !== plate.pixels.width || frame.height !== plate.pixels.height) {
      return refuse('相机画幅与当前画布不同，请先在匹配照片中应用当前画幅')
    }
    if (session.hasUnsaved()) return refuse('等待 3D 场景保存完成后再输出')
    if (
      selectedTarget?.objectId &&
      !objects.some((o) => o.id === selectedTarget.objectId && doc.entries[o.id]?.image)
    )
      return refuse('目标主体已移除，请重新选择')
    if (engineChanged && onlyLights)
      return refuse('引擎已更换，请先完整分层回传，避免遗漏或重复叠加反射和间接光')
    const plan = planDelivery(
      link.previous ?? [],
      output,
      lightChannels(doc, emitters, split),
      selectedTarget,
    )
    if (plan.issue) return refuse(plan.issue)
    if (plan.edited.length && !approveEdits)
      return refuse('「' + plan.edited[0].name + '」有手修。请在分层输出设置中确认保留旧版，或只更新其他灯。')
    opts.stop()
    const controller = new AbortController()
    abort.current = controller
    let comp: ReturnType<typeof createCompositor> | undefined
    setBusy('渲染合成通道…')
    try {
      comp = createCompositor()
      await new Promise((r) => setTimeout(r, 34))
      controller.signal.throwIfAborted()
      const out = await comp.resolve(scene, id, doc, {
        models: opts.models,
        signal: request ? AbortSignal.any([controller.signal, request.signal]) : controller.signal,
        progress: setBusy,
        side: Math.max(frame.width, frame.height),
        split,
        final: true,
        target: selectedTarget,
        layeredLight: true,
        onlyShadows,
        onlyLights,
        native: opts.native,
      })
      const layers: LayerPass[] = []
      let i = 0
      for (const { canvas, ...meta } of out.layers) {
        controller.signal.throwIfAborted()
        setBusy('写入通道 ' + ++i + ' / ' + out.layers.length)
        if (areaOf(canvas)) {
          const blob = await canvasToPngBlob(canvas)
          const inputs = graph.inputs({ ...meta, channelId: meta.groupId ?? meta.lightId }, split)
          layers.push({ ...meta, blob, receipt: await receipt(blob, inputs, split) })
        }
        canvas.width = 1
      }
      controller.signal.throwIfAborted()
      if (!layers.length && selectedTarget && !plan.replace.length)
        return refuse('选定范围没有新增补光或可更新的旧层')
      if (!layers.length && onlyLights && !link.previousLights)
        throw Error('没有新增补光。请勾选主体受光，并确认灯具方向和亮度。')
      if (!layers.length && !(onlyShadows && link.previousShadows) && !(onlyLights && link.previousLights))
        throw Error('没有可见输出，请检查物件的入镜、投影、接影与灯光开关')
      controller.signal.throwIfAborted()
      request?.signal.throwIfAborted()
      request?.check()
      const delivery: Parameters<typeof link.commit>[0] = {
        document: { ...doc, split },
        layers,
        replace: link.replace,
        hideIds: link.previous ? plan.replace.map((p) => p.id) : undefined,
        revision: link.revision,
        onlyShadows,
        onlyLights,
      }
      return await deliver(delivery, request)
    } catch (err) {
      if (request) throw err
      if (!controller.signal.aborted) fail(err)
    } finally {
      comp?.dispose()
      abort.current = null
      setBusy('')
    }
  }
  return {
    models: opts.models,
    setEngine: (engine: 'workbench' | 'realtime_gi') => {
      if (scene && scene.render.engine !== engine && !opts.unavailable && !busy)
        edit(
          [{ op: 'set_render', render: { engine } }],
          engine === 'realtime_gi' ? '启用实时 GI' : '切换工作台',
        )
    },
    componentRevision,
    framePart: opts.framePart,
    canProxy,
    links,
    linked,
    chooseLink,
    bindReference,
    unlinkReference,
    addFitted,
    cameraID: id,
    unavailable: opts.unavailable,
    sourceRequest,
    setSourceRequest,
    openSource,
    editing,
    choosePart,
    partIndex,
    part,
    selectionID,
    componentAction,
    addSolid,
    commitPart,
    enterProxy,
    exitProxy,
    xray,
    setXray,
    reference,
    setReference,
    isolate,
    setIsolate,
    pip,
    setPip,
    inspect,
    doc,
    scene,
    work,
    editProxy,
    setWork: (patch: Partial<Omit<ProxyWork, 'owner'>>) => setWorkspace((old) => old && { ...old, ...patch }),
    jobs: bridge?.subjectJobs,
    proxies: bridge?.proxyJobs,
    modelRefs:
      (active &&
        bridge?.workspace.bindings[active.id]?.refs.filter(
          (r) => r.egress && (!r.view || ['主视图', '侧面', '背面', '三视图'].includes(r.view)),
        )) ||
      [],
    openSubject,
    subjectTab,
    subjectTool,
    sampleSubject,
    reviewing,
    setReview,
    imagePoint,
    hasSun,
    choose: select,
    history,
    step,
    copy,
    modify,
    patch,
    change,
    active,
    selected,
    objects,
    entry,
    locked,
    update,
    draw,
    points,
    height,
    setHeight,
    radius,
    setRadius,
    clickPoint,
    show,
    reset,
    start,
    end,
    preview,
    activeView,
    mode,
    frame,
    inspector,
    setInspector,
    menu,
    setMenu,
    problem,
    setProblem,
    mask,
    setMask,
    plate,
    blocked,
    panelOpen,
    split,
    solo,
    inspectLight,
    brushLight,
    protectLight,
    emitters,
    channels,
    deliveryPlan,
    syncLinks,
    backToImage,
    compareLinks,
    updates,
    summary,
    syncDefault,
    engineChanged,
    rebuild,
    setRebuild,
    allowEdited,
    setAllowEdited: (on: boolean) => setApproval(on ? approvalKey : undefined),
    target,
    selectTarget,
    setSplit,
    onlyShadows,
    onlyLights,
    setOutput,
    send: async () => {
      if (syncDefault) await syncLinks()
      else await outputLayers(output, split, undefined, target, allowEdited)
    },
    outputLayers,
    submit,
    addElement,
    readLayer,
    busy,
    cancel: () => abort.current?.abort(),
    signal: !!abort.current,
    makeGround,
    studio,
    addLight,
    addProxy,
    moveProxy,
    setDirection,
    lightAngles: link && active?.light ? lightAngles(objects, active.id) : undefined,
    importImages,
    openFile,
    extract,
    refine,
    applyMask,
    fit,
    alignContacts,
    fromLayer,
    link,
    native: opts.native,
    refreshSource,
    acceptSource,
    pendingSource,
    setPendingSource,
    measuredHeight,
    cameraDepth,
    setDepth,
    resize,
    scope,
    configure: (patch: Partial<CaptureScope>) => setScope((previous) => ({ ...previous, ...patch })),
    transfer,
    platePlacement,
    plateOpacity,
    setPlateOpacity,
    flipPlate: () => setPlatePlacement((p) => (p === 'behind' ? 'front' : 'behind')),
    focus: opts.focus,
  }
}
export type CompositionTools = ReturnType<typeof useComposition>
