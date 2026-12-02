import type { AnimationPatch, CommandReceipt, ObjectUpdate, SceneObject } from '../api.ts'
import {
  applyOps,
  applyPatch,
  clearPoses,
  contentKeys,
  contentUnit,
  instanceTargets,
  localRevision,
  parsePlaceholder,
  placementKeys,
  placementUnit,
  subtree,
  updateObject,
  withModelRevisions,
  type PosesCleared,
  type ProjectionPatch,
  type SceneState,
  type WireOp,
} from './apply.ts'
import type { ShotEdit } from '../timeline/keys.ts'
import { inContentUnit } from '../timeline/channels.ts'
import { restPosition, restRotation, type PosePatch } from '../pose/stored.ts'

/** A revision, "does not exist", or "whatever this local intent produces". */
export type ExpectedRev = string | null | { after: string }
export type IntentState = 'pending' | 'sent' | 'unknown' | 'blocked'

export type Intent = {
  /** Also the operation_id and the Idempotency-Key. */
  id: string
  createdAt: string
  ops: WireOp[]
  /** Unit revisions as the edit saw them. */
  expected: Record<string, ExpectedRev>
  state: IntentState
  /** Built but not released: Shift+D holds its add until the move ends. */
  held?: boolean
  /** For a blocked intent, the rejected intent it depended on. */
  blockedBy?: string
  /** Undo and redo show the step's recorded state instead of replaying ops. */
  projection?: ProjectionPatch
  /** The undo step this intent reverses or replays. */
  step?: { kind: 'undo' | 'redo'; seq: number }
  coupledID?: string
  historyOrder?: number
  /**
   * One continuous edit, such as typing in one properties field: its commits
   * fold together while unsent. Without a key an edit is a step of its own.
   */
  merge?: string
  /** How prompts name this edit, for example 「移动 3 个物件」. */
  label: string
  /** The values and marker needed to rebuild a shot edit after a timeline conflict. */
  shotEdit?: ShotEdit
  /**
   * A grouping edit's way back, worked out from the snapshot it was made
   * on: its undo step replays this instead of restoring units, which cannot
   * restore the hierarchy.
   */
  inverse?: Extract<WireOp, { op: 'reparent_objects' }>
  /**
   * Confirmed only: what the receipt says the server cleared off the poses
   * (a model change with drop_incompatible_pose), applied after the ops so
   * the base and the undo and redo steps hold what the server holds.
   */
  posesCleared?: PosesCleared
}

export type UnitRevs = Record<string, string>

const hasAny = (u: ObjectUpdate, keys: readonly string[]) =>
  keys.some((k) => (u as Record<string, unknown>)[k] !== undefined)

/** The paths an animation patch writes, each counted in the unit of the field it keys. */
const animationPaths = (u: ObjectUpdate) => {
  const a = u.animation
  return a ? [...(a.clear ?? []), ...(a.delete ?? []).map((d) => d.path), ...(a.set ?? []).map((k) => k.path)] : []
}

/** The units an operation writes. */
export function touchedUnits(op: WireOp, state: SceneState): string[] {
  switch (op.op) {
    case 'rename':
      return ['meta']
    case 'set_environment':
      return ['environment']
    case 'set_render':
      return ['render']
    case 'set_timeline':
      return ['timeline']
    case 'add_objects':
      return ['objects']
    case 'reparent_objects':
      return [
        'objects',
        ...op.moves.filter((m) => m.transform).map((m) => placementUnit(m.object_id)),
        ...(op.remove_groups ?? []).flatMap((id) => [placementUnit(id), contentUnit(id)]),
      ]
    case 'update_objects':
      return op.updates.flatMap((u) => {
        const paths = animationPaths(u)
        return [
          ...(hasAny(u, placementKeys) || paths.some((p) => !inContentUnit(p)) ? [placementUnit(u.object_id)] : []),
          ...(hasAny(u, contentKeys) || paths.some(inContentUnit) ? [contentUnit(u.object_id)] : []),
        ]
      })
    case 'remove_objects': {
      const gone = subtree(state.scene.objects, op.object_ids)
      return [
        'objects',
        ...state.scene.objects
          .filter((o) => gone.has(o.id))
          .flatMap((o) => [placementUnit(o.id), contentUnit(o.id)]),
      ]
    }
    case 'restore_units':
      return op.units
    case 'commit_model':
    case 'derive_model':
      return []
    case 'set_instance_model':
      return instanceTargets(op).map(contentUnit)
  }
}

/** A shot-scoped patch checks the timeline revision without writing the unit. */
export function expectedUnits(op: WireOp, state: SceneState): string[] {
  const written = touchedUnits(op, state)
  const guarded = op.op === 'update_objects'
    ? op.updates.some((u) => u.animation?.marker_id)
    : (op.op === 'set_environment' || op.op === 'set_render') && op.animation?.marker_id
  return guarded ? [...new Set([...written, 'timeline'])] : written
}

/** The units an intent advances: what it touches plus new objects' units. */
export function changedUnits(intent: Intent, state: SceneState): string[] {
  const out = new Set<string>()
  for (const op of intent.ops) {
    for (const u of touchedUnits(op, state)) out.add(u)
    const added = op.op === 'add_objects' ? op.objects : op.op === 'reparent_objects' ? (op.create_groups ?? []) : []
    for (const o of added) {
      out.add(placementUnit(o.id))
      out.add(contentUnit(o.id))
    }
  }
  if (intent.projection) {
    const p = intent.projection
    if (p.put.length || p.removed.length) out.add('objects')
    for (const o of p.put) {
      out.add(placementUnit(o.id))
      out.add(contentUnit(o.id))
    }
  }
  return [...out]
}

/** The units an intent removes, for receipts too large to list them. */
export function removedUnits(intent: Intent, before: SceneState): string[] {
  const ids = new Set<string>(intent.projection?.removed ?? [])
  for (const op of intent.ops)
    if (op.op === 'remove_objects') for (const id of subtree(before.scene.objects, op.object_ids)) ids.add(id)
    else if (op.op === 'reparent_objects') for (const id of op.remove_groups ?? []) ids.add(id)
  return [...ids].flatMap((id) => [placementUnit(id), contentUnit(id)])
}

/** Shows an intent; its own committed models appear under placeholders. */
export function applyIntent(state: SceneState, intent: Intent): SceneState {
  if (intent.projection) return applyPatch(state, intent.projection)
  const after = applyOps(state, withModelRevisions(intent.ops, (ref) => localRevision(intent.id, ref)))
  return intent.posesCleared ? clearPoses(after, intent.posesCleared) : after
}

export type ReceiptModels = NonNullable<CommandReceipt['models']>

/** The intent with every model ID passed through f, in its ops and its projection. */
export function mapModelIDs(intent: Intent, f: (id: string) => string): Intent {
  const model = <T extends { model?: SceneObject['model'] }>(o: T): T =>
    o.model?.content_revision_id !== undefined ? { ...o, model: { ...o.model, content_revision_id: f(o.model.content_revision_id) } } : o
  const ops = intent.ops.map((op): WireOp => {
    switch (op.op) {
      case 'add_objects':
        return { ...op, objects: op.objects.map(model) }
      case 'set_instance_model':
        return model(op)
      case 'commit_model':
        return op.base_content_id !== undefined ? { ...op, base_content_id: f(op.base_content_id) } : op
      case 'derive_model':
        return { ...op, from_revision_id: f(op.from_revision_id), ...(op.base_content_id !== undefined ? { base_content_id: f(op.base_content_id) } : {}) }
      default:
        return op
    }
  })
  const p = intent.projection
  const projection = p && {
    ...p,
    put: p.put.map(model),
    fields: Object.fromEntries(Object.entries(p.fields).map(([id, fields]) => [id, model(fields)])),
  }
  return { ...intent, ops, ...(projection ? { projection } : {}) }
}

/** Intents whose committed models this intent still names by placeholder. */
export function waitsOnModels(intent: Intent): Set<string> {
  const out = new Set<string>()
  mapModelIDs(intent, (id) => {
    const p = parsePlaceholder(id)
    if (p) out.add(p.intent)
    return id
  })
  return out
}

/** Replaces the placeholders of owner's models with the IDs its receipt gave. */
export function resolveModelIDs(intent: Intent, owner: string, models: ReceiptModels): Intent {
  if (!waitsOnModels(intent).has(owner)) return intent
  return mapModelIDs(intent, (id) => {
    const p = parsePlaceholder(id)
    const m = p && p.intent === owner ? models[p.ref] : undefined
    if (!p || !m) return id
    return p.content ? m.content_id : m.content_revision_id
  })
}

/** A confirmed intent as the server applied it: its {ref}s are real revisions, what it cleared off the poses kept. */
export function asConfirmed(intent: Intent, models: ReceiptModels, posesCleared?: PosesCleared): Intent {
  const ops = withModelRevisions(intent.ops, (ref) => models[ref]?.content_revision_id ?? localRevision(intent.id, ref))
  return { ...intent, ops, ...(posesCleared?.length ? { posesCleared } : {}) }
}

/** The view: every intent that is not blocked, in queue order, over base. */
export function project(base: SceneState, queue: readonly Intent[]): SceneState {
  return queue
    .filter((i) => i.state !== 'blocked')
    .reduce(applyIntent, base)
}

/**
 * Records, for each unit an edit touches, the revision it was based on. A
 * unit last changed by a local intent that has no receipt yet waits for that
 * intent ({after}), so the check uses what the edit actually saw.
 */
export function expectedFor(
  units: readonly string[],
  unitRevs: UnitRevs,
  base: SceneState,
  queue: readonly Intent[],
): Record<string, ExpectedRev> {
  const writer = new Map<string, string>()
  let state = base
  for (const intent of queue) {
    if (intent.state === 'blocked') continue
    for (const u of changedUnits(intent, state)) writer.set(u, intent.id)
    state = applyIntent(state, intent)
  }
  const out: Record<string, ExpectedRev> = {}
  for (const u of units) {
    const id = writer.get(u)
    out[u] = id ? { after: id } : (unitRevs[u] ?? null)
  }
  return out
}

const onlySets = (a: AnimationPatch | undefined) => !a?.clear?.length && !a?.delete?.length

/** Folding must preserve clear/delete/set order and a single timeline dependency. */
const foldable = (a: AnimationPatch | undefined, b: AnimationPatch | undefined) =>
  onlySets(a) && onlySets(b) && a?.marker_id === b?.marker_id

function mergeAnimation(a: AnimationPatch | undefined, b: AnimationPatch | undefined): AnimationPatch | undefined {
  if (!a || !b) return b ?? a
  const latest = b.set ?? []
  const set = [...(a.set ?? []).filter((k) => !latest.some((l) => l.path === k.path && l.frame === k.frame)), ...latest]
  return { ...a, ...b, ...(set.length ? { set } : {}) }
}

function mergeShotEdits(a: ShotEdit | undefined, b: ShotEdit | undefined): ShotEdit | undefined {
  if (!a || !b) return b ?? a
  const entries = [...a.entries]
  for (const later of b.entries) {
    const i = entries.findIndex((e) => e.id === later.id && e.path === later.path)
    if (i < 0) entries.push(later)
    else entries[i] = { ...entries[i], value: later.value }
  }
  return { ...a, entries }
}

const compatibleShotEdits = (a: Intent, b: Intent) =>
  a.shotEdit?.markerID === b.shotEdit?.markerID && a.shotEdit?.kind === b.shotEdit?.kind

export function mergeUpdate(a: ObjectUpdate, b: ObjectUpdate): ObjectUpdate {
  const primitive =
    a.primitive && b.primitive
      ? { params: { ...a.primitive.params, ...b.primitive.params } }
      : (b.primitive ?? a.primitive)
  const animation = mergeAnimation(a.animation, b.animation)
  return { ...a, ...b, ...(primitive ? { primitive } : {}), ...(animation ? { animation } : {}), ...(a.pose && b.pose ? { pose: mergePosePatches(a.pose, b.pose) } : {}) }
}

/**
 * Two pose writes as one, by bone: b's fields over a's, b's null resetting
 * the bone, and a's null spelled out at rest so b's field lands on it.
 */
function mergePosePatches(a: PosePatch, b: PosePatch): PosePatch {
  const out: PosePatch = { ...a }
  for (const [key, later] of Object.entries(b)) {
    const was = out[key]
    if (later === null || was === undefined) {
      out[key] = later
      continue
    }
    const base = was ?? { rotation: [...restRotation], ...(key === 'hips' ? { position: [...restPosition] } : {}) }
    out[key] = { ...base, ...later }
  }
  return out
}

const onlyUpdate = (i: Intent) =>
  !i.projection && i.ops.length === 1 && i.ops[0].op === 'update_objects'
    ? i.ops[0]
    : null

/**
 * Adds an edit to the queue. Each intent is one undo step, so edits fold
 * together only when they are one operation to the photographer:
 *  - an update that only touches objects a held add creates is written into
 *    that add, so duplicating and moving is one revision;
 *  - a commit of the same continuous edit (merge key) as the unsent tail, on
 *    exactly its objects, replaces the tail's fields and keeps the tail's
 *    earlier expected revisions;
 *  - likewise an environment or render edit of the same continuous edit as
 *    the unsent tail, such as dragging the sun.
 * Separate operations stay separate however slowly saving goes: folding an
 * add and the scale after it made Cmd+Z remove the new object.
 */
export function enqueue(
  queue: readonly Intent[],
  next: Intent,
): { queue: Intent[]; holder: string } {
  if (next.coupledID) return { queue: [...queue, next], holder: next.id }
  const update = onlyUpdate(next)
  if (update) {
    const ids = new Set(update.updates.map((u) => u.object_id))
    const owner = queue.findIndex(
      (i) =>
        !!i.held &&
        i.ops.some(
          (op) =>
            op.op === 'add_objects' &&
            [...ids].every((id) => op.objects.some((o) => o.id === id)),
        ),
    )
    if (owner >= 0 && !update.updates.some((u) => u.animation?.marker_id)) {
      const byID = new Map(update.updates.map((u) => [u.object_id, u]))
      const rewritten = queue.map((i, n) =>
        n !== owner
          ? i
          : {
              ...i,
              ops: i.ops.map((op) =>
                op.op !== 'add_objects'
                  ? op
                  : {
                      ...op,
                      objects: op.objects.map((o) => {
                        const u = byID.get(o.id)
                        return u ? updateObject(o, u) : o
                      }),
                    },
              ),
            },
      )
      return { queue: rewritten, holder: queue[owner].id }
    }
    const tail = queue.at(-1)
    const sameEdit = next.merge !== undefined && tail?.merge === next.merge
    const tailUpdate = tail && sameEdit && !tail.held && tail.state === 'pending' ? onlyUpdate(tail) : null
    if (tail && tailUpdate) {
      const tailIDs = new Set(tailUpdate.updates.map((u) => u.object_id))
      const latest = new Map(update.updates.map((u) => [u.object_id, u]))
      const folds = compatibleShotEdits(tail, next) && tailUpdate.updates.every((u) => foldable(u.animation, latest.get(u.object_id)?.animation))
      if (folds && tailIDs.size === ids.size && [...ids].every((id) => tailIDs.has(id))) {
        const merged: Intent = {
          ...tail,
          label: next.label,
          expected: { ...next.expected, ...tail.expected },
          shotEdit: mergeShotEdits(tail.shotEdit, next.shotEdit),
          ops: [
            {
              op: 'update_objects',
              updates: tailUpdate.updates.map((u) => mergeUpdate(u, latest.get(u.object_id) ?? { object_id: u.object_id })),
            },
          ],
        }
        return { queue: [...queue.slice(0, -1), merged], holder: tail.id }
      }
    }
  }
  const setting = onlySetting(next)
  const tail = queue.at(-1)
  if (setting && tail && next.merge !== undefined && tail.merge === next.merge && !tail.held && tail.state === 'pending') {
    const before = onlySetting(tail)
    if (before?.op === setting.op && foldable(before.animation, setting.animation) && compatibleShotEdits(tail, next)) {
      const animation = mergeAnimation(before.animation, setting.animation)
      const op: WireOp = before.op === 'set_render' && setting.op === 'set_render'
        ? {
            op: 'set_render',
            ...(before.render || setting.render ? { render: { ...before.render, ...setting.render } } : {}),
            ...(animation ? { animation } : {}),
          }
        : { ...before, ...setting, ...(animation ? { animation } : {}) }
      const merged: Intent = {
        ...tail,
        label: next.label,
        expected: { ...next.expected, ...tail.expected },
        ops: [op],
        shotEdit: mergeShotEdits(tail.shotEdit, next.shotEdit),
      }
      return { queue: [...queue.slice(0, -1), merged], holder: tail.id }
    }
  }
  return { queue: [...queue, next], holder: next.id }
}

/** One environment or render operation, including animation-only edits. */
const onlySetting = (i: Intent) => {
  const op = !i.projection && i.ops.length === 1 ? i.ops[0] : null
  return op && (op.op === 'set_environment' || op.op === 'set_render') ? op : null
}

/** Intents that depend on id, directly or through another dependent. */
export function dependents(queue: readonly Intent[], id: string): Set<string> {
  const out = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    for (const i of queue) {
      if (out.has(i.id) || i.id === id) continue
      const models = waitsOnModels(i)
      const waits =
        models.has(id) ||
        [...models].some((m) => out.has(m)) ||
        Object.values(i.expected).some(
          (e) => e !== null && typeof e === 'object' && (e.after === id || out.has(e.after)),
        )
      if (waits) {
        out.add(i.id)
        grew = true
      }
    }
  }
  return out
}

/** Swaps {after: id} for the revision its receipt produced. */
export function resolveAfter(queue: readonly Intent[], id: string, revision: string): Intent[] {
  return queue.map((i) => {
    let changed = false
    const expected: Record<string, ExpectedRev> = {}
    for (const [u, e] of Object.entries(i.expected)) {
      if (e !== null && typeof e === 'object' && e.after === id) {
        expected[u] = revision
        changed = true
      } else expected[u] = e
    }
    return changed ? { ...i, expected } : i
  })
}

/**
 * An intent may go out once nothing it expects is still waiting and every
 * model it names has a real ID.
 */
export function sendable(i: Intent): boolean {
  return (
    (i.state === 'pending' || i.state === 'unknown') &&
    !i.held &&
    Object.values(i.expected).every((e) => e === null || typeof e === 'string') &&
    waitsOnModels(i).size === 0
  )
}
