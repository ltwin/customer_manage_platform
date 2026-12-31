import { hasTracking, trackRefs, type Tracking } from '../rig/tracking.ts'
import { createStore } from 'zustand/vanilla'
import type { EvaluatedScene, SceneObject, Scene } from '../api.ts'
import { applyBindings, rawStage } from '../rig/attachmentRuntime.ts'
import { lockedIn } from '../objects/shadowBudget.ts'
import { atFrame } from '../rig/relations.ts'
import {
  objectPaths,
  baseValue,
  sceneBaseValue,
  sceneChannelPaths,
  SCENE_TARGET,
} from '../timeline/channels.ts'
import { evaluateChannelsAt, withUnkeyedScene, type PathValues } from '../timeline/evaluate.ts'
import { sceneChannelUnit } from '../timeline/channels.ts'
import { sameValue, objectOfUnit } from './apply.ts'
import type { CoupledDraftEvent } from './undo.ts'
import type { Intent } from './intents.ts'

type Binding = NonNullable<SceneObject['bone_links']>[number]
export type FramePatch = {
  frame: number
  values: PathValues
  before: PathValues
  links: Record<string, { before?: Binding; value: Binding }>
  extra: SceneObject[]
}
type Key = string | symbol
type Step = { before?: FramePatch; after?: FramePatch; order: number; key?: Key; time: number }
type State = { active?: FramePatch; past: Step[]; future: Step[]; epoch: number }
export type WorkingFrame = ReturnType<typeof workingFrame>
export const affects = (p: FramePatch | undefined, id: string) =>
  !!(
    p?.values[id] ||
    p?.links[id] ||
    (p &&
      Object.values(p.links).some((link) => link.value.actor_id === id || link.before?.actor_id === id)) ||
    p?.extra.some((o) => o.id === id || o.bone_links?.some((k) => k.actor_id === id))
  )

// Object-local adjustments can go away with their owner. Relationships on
// *surviving* objects must not be silently discarded by deleting their target.
export function removalDependency(p: FramePatch, gone: ReadonlySet<string>) {
  const missing = (id: unknown) => typeof id === 'string' && gone.has(id)
  for (const [id, link] of Object.entries(p.links))
    if (!gone.has(id) && (missing(link.value.actor_id) || missing(link.before?.actor_id))) return '持握绑定'
  for (const [id, paths] of Object.entries(p.values)) {
    if (gone.has(id)) continue
    const t = paths.tracking as Tracking | undefined
    if (
      missing(t?.target?.object_id) ||
      missing(t?.focus?.object_id) ||
      missing(paths['camera.focus_object_id'])
    )
      return '跟踪或对焦'
  }
  for (const o of p.extra) {
    if (o.bone_links?.some((k) => missing(k.actor_id))) return '持握绑定'
    if (trackRefs(o).some((k) => missing(k.object_id)) || missing(o.camera?.focus_object_id))
      return '跟踪或对焦'
    if (missing(o.parent_id)) return '父子关系'
  }
}

function objectEdits(p: FramePatch, ids: ReadonlySet<string>, take: boolean): FramePatch | undefined {
  const select = <T>(fields: Record<string, T>) =>
    Object.fromEntries(Object.entries(fields).filter(([id]) => ids.has(id) === take))
  const values = select(p.values)
  const links = select(p.links)
  const extra = take ? [] : p.extra
  if (!Object.keys(values).length && !Object.keys(links).length && !extra.length) return
  return { frame: p.frame, values, before: select(p.before), links, extra }
}

// Photography reads the confirmed document, unlike the optimistic viewport.
// While undo is restoring a deleted object, its hand edits must wait for it.
export function confirmedFrame(p: FramePatch | undefined, queue: readonly Intent[]) {
  if (!p || !queue.length) return p
  const restoring = new Set(
    queue.flatMap((i) =>
      i.coupledID && i.step?.kind === 'undo' ? (i.projection?.put.map((o) => o.id) ?? []) : [],
    ),
  )
  return restoring.size ? objectEdits(p, restoring, false) : p
}

// Retain only manual field changes. A later undo overlays those fields on
// the latest native revision. It never restores a copy of the whole scene.
export function framePatch(
  frame: number,
  stored: EvaluatedScene,
  proposal: EvaluatedScene,
  virtual?: SceneObject,
): FramePatch | undefined {
  const old = new Map(stored.objects.map((o) => [o.id, o]))
  const values: PathValues = {},
    before: PathValues = {},
    links: FramePatch['links'] = {},
    extra: SceneObject[] = []
  function write(id: string, path: string, prev: unknown, next: unknown) {
    if (next === undefined || prev === undefined || sameValue(prev, next)) return
    ;(values[id] ??= {})[path] = next
    ;(before[id] ??= {})[path] = prev
  }
  for (const o of proposal.objects) {
    const from = old.get(o.id)
    if (!from) {
      if (
        o.id !== virtual?.id ||
        !sameValue(virtual.transform, o.transform) ||
        !sameValue(virtual.camera, o.camera) ||
        hasTracking(o)
      )
        extra.push(o)
      continue
    }
    if (o === from) continue
    for (const path of new Set([...objectPaths(o), ...objectPaths(from)]))
      write(o.id, path, baseValue(from, path), baseValue(o, path))
    const prev = atFrame(from.bone_links, frame),
      next = atFrame(o.bone_links, frame)
    if (!sameValue(prev, next)) links[o.id] = { before: prev, value: next ?? { mode: 'free', frame } }
  }
  for (const path of sceneChannelPaths(proposal))
    write(SCENE_TARGET, path, sceneBaseValue(stored, path), sceneBaseValue(proposal, path))
  if (!Object.keys(values).length && !Object.keys(links).length && !extra.length) return
  return { frame, values, before, links, extra }
}

export function projectedChannels(stored: EvaluatedScene, p: FramePatch) {
  const known = new Set(stored.objects.map((o) => o.id))
  const overlay = withUnkeyedScene(stored, p.values)
  const objects = overlay.objects.map((o) => {
    const link = p.links[o.id]
    return link ? { ...o, bone_links: [link.value] } : o
  })
  return { ...overlay, objects: [...objects, ...p.extra.filter((o) => !known.has(o.id))] }
}

export function projectFrame(scene: EvaluatedScene, frame: number, p?: FramePatch) {
  if (!p || p.frame !== frame) return scene
  return applyBindings(projectedChannels(rawStage(scene)?.scene ?? scene, p), frame)
}

// A concurrent change is resolved per field. In particular, dropping one
// colliding lamp adjustment must never discard a pose or undo a scene edit.
export function reconcileFrame(scene: Scene, p?: FramePatch, keep = false) {
  let issue = ''
  let canKeep = true
  if (!p) return { issue, canKeep, patch: p }
  const current = evaluateChannelsAt(scene, p.frame)
  const objects = new Map(current.objects.map((o) => [o.id, o]))
  const locked = lockedIn(current.objects)
  const known = (id: string) => objects.has(id) || p.extra.some((o) => o.id === id)
  const conflict = (why: string, blocked = false) => {
    issue ||= why
    if (blocked) canKeep = false
    return !keep || blocked
  }
  const values: PathValues = {},
    before: PathValues = {},
    links: FramePatch['links'] = {}
  for (const [id, paths] of Object.entries(p.before)) {
    const o = objects.get(id)
    if (id !== SCENE_TARGET && (!o || locked(id))) {
      conflict('正在调整的物件已被删除或锁定', true)
      continue
    }
    for (const [path, was] of Object.entries(paths)) {
      const now = o ? baseValue(o, path) : sceneBaseValue(current, path)
      const wanted = p.values[id][path]
      if (sameValue(now, wanted)) continue
      if (path === 'tracking') {
        const t = wanted as Tracking
        if ([t.target, t.focus].some((p) => p && !known(p.object_id)) && conflict('跟踪目标已移除', true))
          continue
      }
      if (!sameValue(was, now) && conflict((o?.name || '环境') + '的同一参数已被修改', now === undefined))
        continue
      ;(values[id] ??= {})[path] = wanted
      ;(before[id] ??= {})[path] = now
    }
  }
  for (const [id, l] of Object.entries(p.links)) {
    const o = objects.get(id)
    const now = atFrame(o?.bone_links, p.frame)
    if (sameValue(now, l.value)) continue
    if (!o || locked(id) || (l.value.actor_id && !known(l.value.actor_id))) {
      conflict('绑定目标已锁定或移除', true)
      continue
    }
    if (!sameValue(now, l.before) && conflict((o.name || '道具') + '的绑定已被修改')) continue
    links[id] = { before: now, value: l.value }
  }
  const extra = p.extra.filter((o) => {
    if (objects.has(o.id)) return !conflict('试摆物件已存在', true)
    if (trackRefs(o).some((p) => !known(p.object_id))) return !conflict('跟踪目标已移除', true)
    if (o.bone_links?.some((k) => k.actor_id && !known(k.actor_id))) return !conflict('持握人物已移除', true)
    return true
  })
  const patch =
    Object.keys(values).length || Object.keys(links).length || extra.length
      ? { frame: p.frame, values, before, links, extra }
      : undefined
  return { issue, canKeep, patch }
}
export function frameConflict(scene: Scene, p?: FramePatch) {
  return reconcileFrame(scene, p).issue
}

// Use the native undo clock so interleaved base edits, unkeyed edits and
// photo gestures sort chronologically. Remote revisions never call record().
export function workingFrame() {
  const store = createStore<State>(() => ({ past: [], future: [], epoch: 0 }))
  function record(after: FramePatch | undefined, order: number, key?: Key, time = Date.now()) {
    const s = store.getState()
    if (sameValue(s.active, after)) return
    const top = s.past.at(-1)
    const merge =
      key !== undefined &&
      top?.key === key &&
      top.order === order - 1 &&
      (typeof key === 'symbol' || time - top.time < 650)
    const step = { before: merge ? top.before : s.active, after, order, key, time }
    const past = merge ? s.past.slice(0, -1) : s.past
    store.setState({
      active: after,
      past: sameValue(step.before, after) ? past : [...past.slice(-59), step],
      future: [],
    })
  }
  function step(direction: 'undo' | 'redo') {
    const s = store.getState()
    const undo = direction === 'undo'
    const item = (undo ? s.past : s.future).at(-1)
    if (!item) return
    store.setState({
      active: undo ? item.before : item.after,
      past: undo ? s.past.slice(0, -1) : [...s.past, item],
      future: undo ? [...s.future, item] : s.future.slice(0, -1),
      epoch: s.epoch + 1,
    })
  }
  // The scene deletion owns the undo step. Save only the removed fields, not
  // a scene snapshot or a second local step. Older gestures stay undoable.
  const removals = new Map<
    string,
    { ids: ReadonlySet<string>; fields: FramePatch; order: number; restored: boolean }
  >()
  function detach(id: string, ids: ReadonlySet<string>, order: number) {
    const { active } = store.getState()
    const fields = active && objectEdits(active, ids, true)
    if (!fields) return
    const affected = new Set([...Object.keys(fields.values), ...Object.keys(fields.links)])
    removals.set(id, { ids: affected, fields, order, restored: false })
    settleRemoval(id, 'redo')
  }
  function settleRemoval(id: string, event: CoupledDraftEvent) {
    const removal = removals.get(id)
    if (!removal || event === 'saved' || event === 'confirm') return
    const { ids, fields, order } = removal
    if (event === 'forget' || event === 'rollback' || event === 'redoInvalidated') removals.delete(id)
    const restore =
      event === 'undo' || event === 'rollback' || event === 'redoRejected' || event === 'redoInvalidated'
    if (event === 'forget' && removal.restored) return
    removal.restored = restore
    const update = (p?: FramePatch): FramePatch | undefined => {
      if (p && p.frame !== fields.frame) return p
      if (!restore) return p && objectEdits(p, ids, false)
      if (!p) return fields
      return {
        ...p,
        values: { ...fields.values, ...p.values },
        before: { ...fields.before, ...p.before },
        links: { ...fields.links, ...p.links },
      }
    }
    // A refused write can arrive after a new gesture. Its undo must retain
    // the restored fields. An invalidated delete must not resurrect stale IDs.
    const revise = (steps: Step[]) =>
      steps
        .map((item) =>
          event === 'forget' || item.order > order
            ? { ...item, before: update(item.before), after: update(item.after) }
            : item,
        )
        .filter((item) => !sameValue(item.before, item.after))
    const s = store.getState()
    const rebase = event !== 'undo' && event !== 'redo'
    store.setState({
      active: update(s.active),
      epoch: s.epoch + 1,
      ...(rebase && { past: revise(s.past), future: revise(s.future) }),
    })
  }
  const clear = () => {
    removals.clear()
    store.setState((s) => ({ active: undefined, past: [], future: [], epoch: s.epoch + 1 }))
  }
  const clearRedo = () => {
    if (store.getState().future.length) store.setState({ future: [] })
  }
  function resolve(scene: Scene, keep: boolean) {
    const s = store.getState()
    const revised = reconcileFrame(scene, s.active, keep)
    if (!revised.issue || (keep && !revised.canKeep)) return
    const remap = (p?: FramePatch) => reconcileFrame(scene, p, keep).patch
    const past = s.past
      .map((item) => ({ ...item, before: remap(item.before), after: remap(item.after) }))
      .filter((item) => !sameValue(item.before, item.after))
    store.setState({ active: revised.patch, past, future: [], epoch: s.epoch + 1 })
  }
  return { store, record, step, clear, clearRedo, resolve, detach, settleRemoval }
}

export function restoreWarning(scene: Scene, p: FramePatch | undefined, units: readonly string[]) {
  if (!p) return ''
  for (const unit of units) {
    const target = objectOfUnit(unit)
    if (target && affects(p, target.id)) {
      const label = scene.objects.find((o) => o.id === target.id)?.name ?? '物件'
      return '「' + label + '」有未拍下的手动调整。请先拍下或还原相关调整，再从这里撤回。'
    }
    if (
      (unit === 'environment' || unit === 'render') &&
      Object.keys(p.values[SCENE_TARGET] ?? {}).some((path) => sceneChannelUnit(path) === unit)
    )
      return '环境有未拍下的手动调整。请先拍下或还原相关调整。'
  }
  return ''
}
