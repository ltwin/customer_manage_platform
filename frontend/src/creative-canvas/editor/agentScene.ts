import type { components } from '../../api/schema'
import { ApiError } from '../../api/transport.ts'
import type { BridgeMarker } from '../../creative-scene/agentBridge.ts'
import type { RestoreBatch, RunChange } from '../../creative-scene/api.ts'
import { bonePath, channelSpecs, sceneChannelUnit } from '../../creative-scene/timeline/channels.ts'
import { MAX_TIMELINE_FRAME } from '../../creative-scene/timeline/dopeSheet.ts'
import * as api from './api.ts'
import { blockTask, text, type AgentBlock } from './agentBlocks.ts'
import { useAgentRuns } from './agentRuns.ts'

// What the panel shows of the scene tools: screenshots under render_view,
// and after a run, what it changed in each scene with a way back. Both come
// from tool details, read once per finished block.

export type Detail = components['schemas']['CreativeAgentBlockDetail']

/** The tools that write scenes; their arguments name the scene. */
export const sceneWriteTools: ReadonlySet<string> = new Set([
  'edit_scene',
  'write_model',
  'pose_character',
  'compose_shots',
  'set_grip',
  'adjust_studio',
])

const details = new Map<string, Promise<Detail>>()

/** A finished tool block's arguments and result; a failed read is tried again next time. */
export function finishedDetail(
  block: Pick<AgentBlock, 'id' | 'run_id'> & Partial<AgentBlock>,
  read: <T>(path: string) => Promise<T> = api.read,
): Promise<Detail> {
  const task = block.type === 'tool' && block.payload && block.payload_version !== undefined
    ? blockTask(block as AgentBlock) : undefined
  const key = `${block.run_id}:${block.id}:${block.state ?? ''}:${task?.revision ?? ''}`
  let detail = details.get(key)
  if (!detail) {
    detail = read<Detail>(
      `/agent-runs/${encodeURIComponent(block.run_id)}/blocks/${encodeURIComponent(block.id)}/detail`,
    )
    details.set(key, detail)
    detail.catch(() => {
      if (details.get(key) === detail) details.delete(key)
    })
  }
  return detail
}

type RecordValue = Record<string, unknown>
const fields = (value: unknown): RecordValue | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const ids = (value: unknown): string[] => list(value).filter((id): id is string => typeof id === 'string' && !!id)
const bonesOfPaths = (paths: readonly string[]) => [...new Set(paths.flatMap((path) => bonePath(path)?.key ?? []))]
const revertedTarget = (value: unknown) => {
  const entry = fields(value)
  return entry?.object_id ?? entry?.unit
}
const frameNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TIMELINE_FRAME

function resultObject(detail: Detail): RecordValue | null {
  if (!detail.result) return null
  try {
    return fields(JSON.parse(detail.result))
  } catch {
    return null
  }
}

/** The screenshot render_view handed back, as a content revision. */
export function screenshotRevision(detail: Detail): string | null {
  const id = resultObject(detail)?.content_revision_id
  return typeof id === 'string' && id ? id : null
}

/**
 * The objects a message was asked about, as its tag reads: the one object, or
 * the first and how many; detail names them all.
 */
export function selectionLabel(names: string[]): {
  label: string
  detail: string
} {
  const shown = names.map((name) => name || '未命名物体')
  return {
    label:
      shown.length > 1
        ? `${shown[0]} 等 ${shown.length} 个物体`
        : (shown[0] ?? ''),
    detail: shown.join('、'),
  }
}

/** The scene a tool call worked on. */
export function documentOf(detail: Detail): string | null {
  const id = detail.arguments?.document_id
  return typeof id === 'string' && id ? id : null
}

export type EvidenceFrameRef = { kind: 'shot'; shotID: string } | { kind: 'frame'; frame: number }
export type OperationEvidence = {
  scope: 'shot' | 'frame' | 'global' | 'clear_channel' | 'delete_object' | 'revert' | 'unknown'
  frameRef?: EvidenceFrameRef
  paths?: readonly string[]
  bones?: readonly string[]
  touchedMaterial?: boolean
  touchedData?: boolean
}
export type TargetEvidence = { ops: OperationEvidence[]; incomplete: boolean }
export type ResolvedLocation = {
  level: 'L1' | 'L2' | 'L3' | 'none'
  autoFrame: number | null
  autoShotID: string | null
  frames: number[]
  paths: string[]
  bones: string[]
  touchedMaterial: boolean
  touchedData: boolean
}

const objectPaths = new Set(channelSpecs.map((spec) => spec.path))
const evidencePath = (target: string, path: string) =>
  target === 'environment' || target === 'render'
    ? sceneChannelUnit(path) === target
    : objectPaths.has(path) || !!bonePath(path)

function shotPaths(target: string, fieldsToKey: RecordValue): string[] {
  const paths: string[] = []
  const walk = (record: RecordValue, prefix: string) => {
    for (const [key, value] of Object.entries(record)) {
      if (key.includes('.')) continue
      const path = prefix + key
      if (evidencePath(target, path)) paths.push(path)
      else if (prefix === 'pose.' && value === null) {
        if (bonePath(`${path}.rotation`)) paths.push(`${path}.rotation`)
        if (key === 'hips') paths.push('pose.hips.position')
      } else {
        const nested = fields(value)
        if (nested) walk(nested, path + '.')
      }
    }
  }
  walk(fieldsToKey, '')
  // The server converts these two explicit orientations to rotation.
  if ('look_at' in fieldsToKey || 'yaw_deg' in fieldsToKey) paths.push('transform.rotation')
  return [...new Set(paths)]
}

/** The list comes from run-changes. Tool receipts only qualify how to locate it. */
export function extractRunEvidence(
  blocks: readonly AgentBlock[],
  detailsByBlockID: ReadonlyMap<string, Detail>,
  documentID: string,
  runRevisions: readonly string[],
): Map<string, TargetEvidence> {
  const evidence = new Map<string, TargetEvidence>()
  const listedRevisions = new Set(runRevisions)
  const covered = new Set<string>()
  let incomplete = false
  const cover = (revision: number) => {
    const id = String(revision)
    if (listedRevisions.size && !listedRevisions.has(id)) return false
    covered.add(id)
    return true
  }
  const add = (target: string, op: OperationEvidence) => {
    const pathBones = op.paths ? bonesOfPaths(op.paths) : []
    const bones = [...new Set([...(op.bones ?? []), ...pathBones])]
    const operation = bones.length ? { ...op, bones } : op
    const entry = evidence.get(target)
    if (entry) entry.ops.push(operation)
    else evidence.set(target, { ops: [operation], incomplete: false })
  }
  const addEdit = (target: string, patch: RecordValue, frameRef?: EvidenceFrameRef) => {
    const { animation, object_id: _objectID, ...base } = patch
    const anim = fields(animation)
    const flags = {
      touchedMaterial: 'material_slots' in base,
      touchedData: ['primitive', 'light', 'camera', 'volume', 'model', 'pose'].some((key) => key in base),
    }
    if (Object.keys(base).length) {
      if (frameRef) {
        add(target, { scope: frameRef.kind, frameRef, paths: shotPaths(target, base), ...flags })
      } else add(target, { scope: 'global', ...flags })
    }
    for (const item of [...list(anim?.set), ...list(anim?.delete)]) {
      const key = fields(item)
      if (!key || typeof key.path !== 'string' || !frameNumber(key.frame) || !evidencePath(target, key.path)) {
        add(target, { scope: 'unknown' })
        continue
      }
      add(target, { scope: 'frame', frameRef: { kind: 'frame', frame: key.frame }, paths: [key.path] })
    }
    for (const path of ids(anim?.clear)) {
      add(target, { scope: 'clear_channel', paths: evidencePath(target, path) ? [path] : [] })
    }
    if (!Object.keys(base).length && !list(anim?.set).length && !list(anim?.delete).length && !list(anim?.clear).length) {
      add(target, { scope: 'unknown' })
    }
  }

  for (const block of blocks) {
    const tool = text(block.payload.tool_key)
    if (block.type !== 'tool' || block.state !== 'succeeded' || !sceneWriteTools.has(tool)) continue
    const task = tool === 'write_model' || tool === 'pose_character' ? blockTask(block) : undefined
    const background = task?.mode === 'background'
    if (background && task.state !== 'succeeded') continue
    const detail = detailsByBlockID.get(block.id)
    const detailDocument = detail && documentOf(detail)
    if (!detail || !detailDocument) {
      // With an authoritative list, missing details count only against
      // documents whose revisions are still unaccounted for below.
      if (!runRevisions.length) incomplete = true
      continue
    }
    if (detailDocument !== documentID) continue
    const result = resultObject(detail)
    if (!result && !background) {
      incomplete = true
      continue
    }
    if (tool === 'write_model') {
      // Background detail can preserve the original running receipt. The
      // versioned task projection carries the final domain result in that case.
      const receipt = background && typeof result?.written_revision !== 'number' ? task.result : result
      if (typeof receipt?.written_revision !== 'number' || receipt.status === 'conflict' ||
          (!background && receipt.status !== 'succeeded') || !cover(receipt.written_revision)) continue
      const written = ids(receipt.object_ids)
      const replace = fields(fields(detail.arguments.target)?.replace)?.object_id
      const targets = written.length ? written : !background && typeof replace === 'string' ? [replace] : []
      if (!targets.length) incomplete = true
      for (const id of targets) add(id, { scope: 'global', touchedData: true })
      continue
    }
    if (tool === 'pose_character') {
      const receipt = background && typeof result?.written_revision !== 'number' ? task.result : result
      if (!receipt || receipt.status === 'conflict' || receipt.unchanged === true) continue
      if (typeof receipt.written_revision !== 'number' ||
          (!background && receipt.status !== 'succeeded') || !cover(receipt.written_revision)) continue
      const targetID = typeof receipt.object_id === 'string' && receipt.object_id
        ? receipt.object_id
        : typeof detail.arguments.object_id === 'string' && detail.arguments.object_id
          ? detail.arguments.object_id
          : ''
      if (!targetID) {
        incomplete = true
        continue
      }
      const baseMode = fields(detail.arguments.base_pose)?.mode
      const baseTouchesHips = baseMode === 'reset' || baseMode === 'asset'
      const hasHipsPosArg = 'hips_position' in detail.arguments && detail.arguments.hips_position !== undefined
      const jointsArg = fields(detail.arguments.joints)
      const hasHipsRotArg = !!jointsArg && 'hips' in jointsArg && jointsArg.hips !== undefined
      const appliedBones = ids(receipt.applied_bones)
      const paths = appliedBones.flatMap((bone) => {
        if (bone !== 'hips') return bonePath(`pose.${bone}.rotation`) ? [`pose.${bone}.rotation`] : []
        if (baseTouchesHips) return []
        if (hasHipsPosArg && !hasHipsRotArg) return ['pose.hips.position']
        if (hasHipsRotArg && !hasHipsPosArg) return ['pose.hips.rotation']
        return []
      })
      const frame = frameNumber(receipt.frame)
        ? receipt.frame
        : frameNumber(detail.arguments.frame)
          ? detail.arguments.frame
          : undefined
      if (frame !== undefined) {
        add(targetID, { scope: 'frame', frameRef: { kind: 'frame', frame }, paths, bones: appliedBones, touchedData: true })
      } else {
        add(targetID, { scope: 'global', paths, bones: appliedBones, touchedData: true })
      }
      continue
    }
    if (!result || result.status === 'conflict') continue
    const truncated = result.success === true && typeof result.item_id === 'string' &&
      typeof result.byte_size === 'number' && typeof result.read_tool === 'string' && 'preview' in result
    if (typeof result.written_revision === 'number') {
      if (!cover(result.written_revision)) continue
    } else if (truncated) incomplete = true
    else continue

    const args = detail.arguments
    const shotID = typeof args.shot === 'string' ? args.shot : ''
    const topFrameRef: EvidenceFrameRef | undefined = frameNumber(args.frame)
      ? { kind: 'frame', frame: args.frame }
      : shotID ? { kind: 'shot', shotID } : undefined
    let addedShot = 0
    let addedObject = 0
    const addedShots = list(result.added_shots)
    const addedObjects = list(result.added_object_ids)
    if (tool === 'adjust_studio' || tool === 'set_grip') {
      const id = typeof result.object_id === 'string' ? result.object_id : args.object_id
      const paths = ids(result.paths)
      if (typeof id !== 'string') incomplete = true
      else if (topFrameRef && (result.scope === 'frame' || tool === 'set_grip')) {
        add(id, { scope: 'frame', frameRef: topFrameRef, paths, touchedData: true })
      } else add(id, { scope: 'global', paths, touchedData: true })
      continue
    }
    const operations = list(args.operations)
    if (!operations.length) incomplete = true
    for (const item of operations) {
      const op = fields(item)
      if (!op) {
        incomplete = true
        continue
      }
      switch (op.op) {
        case 'update_objects':
          for (const item of list(op.updates)) {
            const update = fields(item)
            if (update && typeof update.object_id === 'string') addEdit(update.object_id, update, topFrameRef)
            else incomplete = true
          }
          break
        case 'add_objects':
          for (const item of list(op.objects)) {
            const object = fields(item)
            const id = addedObjects[addedObject++] ?? object?.id
            if (typeof id !== 'string') incomplete = true
            else if (shotID && object?.only_in_shot === true) {
              add(id, { scope: 'shot', frameRef: { kind: 'shot', shotID }, paths: ['visible'], touchedData: true })
            } else add(id, { scope: 'global', touchedData: true })
          }
          break
        case 'remove_objects':
          const descendants = operations.length === 1 ? ids(result.changed_objects) : []
          for (const id of new Set([...ids(op.object_ids), ...descendants])) {
            add(id, { scope: 'delete_object' })
          }
          break
        case 'set_environment':
        case 'set_render': {
          const unit = op.op === 'set_environment' ? 'environment' : 'render'
          // The settings patch is nested, while free key commands are at op level.
          const settings = unit in op ? { [unit]: op[unit] } : {}
          addEdit(unit, { ...settings, animation: op.animation }, topFrameRef)
          break
        }
        case 'set_timeline':
          add('timeline', { scope: 'global' })
          break
        case 'add_shot':
        case 'update_shot':
        case 'remove_shot': {
          const assigned = op.op === 'add_shot' ? addedShots[addedShot++] : undefined
          const id = assigned ?? op.id
          if (typeof id === 'string') add('timeline', { scope: 'shot', frameRef: { kind: 'shot', shotID: id } })
          else if (frameNumber(op.frame)) add('timeline', { scope: 'frame', frameRef: { kind: 'frame', frame: op.frame } })
          else add('timeline', { scope: 'unknown' })
          const changed = ids(result.changed_objects)
          for (const objectID of changed) add(objectID, { scope: 'unknown' })
          if (typeof result.changed_count === 'number' && result.changed_count > changed.length) incomplete = true
          break
        }
        case 'set_instance_model':
          for (const id of new Set([...ids([op.object_id]), ...ids(op.object_ids)])) {
            add(id, { scope: 'global', touchedData: true, touchedMaterial: 'material_slots' in op })
          }
          break
        case 'reparent_objects':
          for (const id of ids([
            ...list(op.moves).map((move) => fields(move)?.object_id),
            ...list(op.create_groups).map((group) => fields(group)?.id),
            ...list(op.remove_groups),
          ])) add(id, { scope: 'unknown' })
          break
        case 'revert_run': {
          if (typeof result.written_revision !== 'number') break
          const restored = list(result.restored)
          const skipped = new Set(list(result.skipped).map(revertedTarget))
          if (!restored.length || (typeof result.restored_count === 'number' && result.restored_count > restored.length)) incomplete = true
          for (const item of restored) {
            const target = revertedTarget(item)
            if (typeof target === 'string' && !skipped.has(target)) add(target, { scope: 'revert' })
            else incomplete = true
          }
          break
        }
        default: {
          const targets = ids([op.object_id, op.unit, ...list(op.object_ids)])
          for (const target of targets) add(target, { scope: 'unknown' })
          if (!targets.length) incomplete = true
        }
      }
    }
  }
  // A live receipt may lag the authoritative list (or a detail may be gone).
  if (incomplete || runRevisions.some((revision) => !covered.has(revision))) {
    for (const target of evidence.values()) target.incomplete = true
  }
  return evidence
}

export function resolveEntryLocation(
  entry: RunChange,
  evidence: ReadonlyMap<string, TargetEvidence>,
  markers: readonly BridgeMarker[],
): ResolvedLocation {
  const object = entry.target.kind === 'object'
  const target = object ? entry.target.object_id : entry.target.unit
  const locate = object ? !!target : target === 'environment' || target === 'render' || target === 'timeline'
  const { ops, incomplete } = (locate && target && evidence.get(target)) || { ops: [], incomplete: true }
  const paths = [...new Set(ops.flatMap((op) => op.paths ?? []))]
  const bones = [...new Set([...ops.flatMap((op) => op.bones ?? []), ...bonesOfPaths(paths)])]
  const byFrame = new Map<number, Set<string>>()
  let hasUnresolvedRef = false
  for (const { scope, frameRef } of ops) {
    if (!frameRef) {
      if (scope === 'shot' || scope === 'frame') hasUnresolvedRef = true
      continue
    }
    const shot = frameRef.kind === 'shot' ? markers.find((marker) => marker.id === frameRef.shotID) : undefined
    const frame = frameRef.kind === 'frame' ? frameRef.frame : shot?.frame
    if (!frameNumber(frame)) {
      hasUnresolvedRef = true
      continue
    }
    const shots = byFrame.get(frame) ?? new Set<string>()
    if (shot) shots.add(shot.id)
    byFrame.set(frame, shots)
  }
  const frames = [...byFrame.keys()].sort((a, b) => a - b)
  const exact = !incomplete && !hasUnresolvedRef && ops.length > 0 && frames.length === 1 &&
    ops.every((op) => op.scope === 'shot' || op.scope === 'frame')
  const l1 = object && exact && entry.change !== 'removed' && (paths.length > 0 || bones.length > 0)
  const autoFrame = locate && (object ? l1 : exact) ? frames[0] : null
  const shots = autoFrame === null ? undefined : byFrame.get(autoFrame)
  return {
    level: !locate ? 'none' : object ? l1 ? 'L1' : 'L2' : 'L3',
    autoFrame,
    autoShotID: shots?.size === 1 ? [...shots][0] : null,
    frames, paths, bones,
    touchedMaterial: ops.some((op) => op.touchedMaterial),
    touchedData: ops.some((op) => op.touchedData),
  }
}

export function restoreScopeInfo(entry: RunChange): { shortLabel: string; detail: string; destructive: boolean } {
  const { restore, target } = entry
  const name = entry.name || '未命名'
  if (target.kind === 'unit' && target.unit === 'objects') {
    return { shortLabel: '层级调整', detail: '层级调整暂不支持逐项恢复，请在历史版本中整场恢复', destructive: false }
  }
  if (!restore) return { shortLabel: '', detail: entry.blocked ? blockedText(entry.blocked) : '', destructive: false }
  const from = restore.from_revision
  if (entry.change === 'added') {
    return { shortLabel: '移除新增物件', detail: `将移除本轮新增的「${name}」（含摆放与内容，回退至第 ${from} 版，并校验物件列表）`, destructive: true }
  }
  if (entry.change === 'removed') {
    return { shortLabel: '加回被删物件', detail: `将加回本轮删除的「${name}」（含摆放与内容，恢复至第 ${from} 版）`, destructive: false }
  }
  const scopes = restore.units.map((unit) => {
    if (target.kind === 'object' && unit === `object:${target.object_id}`) return ['摆放与名称/变换动画', '摆放、名称、显隐/锁定与变换/可见性动画']
    if (target.kind === 'object' && unit === `object:${target.object_id}:content`) {
      return ['完整内容单元', '完整内容单元（含该物件材质、参数、灯光/相机与全部骨骼姿态/动画）']
    }
    switch (unit) {
      case 'environment': return ['世界环境与动画', '世界环境设置与环境动画']
      case 'render': return ['渲染设置与动画', '渲染设置与曝光动画']
      case 'timeline': return ['整个时间线', '整个时间线（分镜、帧率与播放区间）']
      case 'meta': return ['场景标题', '场景标题']
      default: return ['改动单元', '此改动单元']
    }
  })
  return {
    shortLabel: scopes.map(([label]) => label).join('、'),
    detail: `将恢复「${name}」的${scopes.map(([, detail]) => detail).join('、')}至第 ${from} 版`,
    destructive: false,
  }
}

const restoredByRunDoc = new Map<string, ReadonlySet<string>>()
const noRestoredRevisions: ReadonlySet<string> = new Set()
const restoredListeners = new Set<() => void>()
export function subscribeRestoredRevisions(listener: () => void): () => void {
  restoredListeners.add(listener)
  return () => restoredListeners.delete(listener)
}
export function getRestoredRevisions(documentID: string, runID: string): ReadonlySet<string> {
  return restoredByRunDoc.get(`${documentID}::${runID}`) ?? noRestoredRevisions
}
export function recordRestoredRevisions(documentID: string, runID: string, revisions: readonly string[]): ReadonlySet<string> {
  const next = new Set([...getRestoredRevisions(documentID, runID), ...revisions])
  restoredByRunDoc.set(`${documentID}::${runID}`, next)
  for (const listener of restoredListeners) listener()
  return next
}
export function clearAllRestoredRevisions(): void {
  restoredByRunDoc.clear()
  for (const listener of restoredListeners) listener()
}

useAgentRuns.subscribe((next, prev) => {
  if (next.runs !== prev.runs && !Object.keys(next.runs).length && Object.keys(prev.runs).length) {
    clearAllRestoredRevisions()
    details.clear()
  }
})

export const changeLabels: Record<RunChange['change'], string> = {
  added: '新增',
  removed: '删除',
  modified: '修改',
}

const actorNames = {
  photographer: '你',
  agent: '助手的其他运行',
  system: '系统',
} as const

/** Why a change cannot be put back on its own. */
export function blockedText(
  blocked: NonNullable<RunChange['blocked']>,
): string {
  switch (blocked.reason) {
    case 'changed_by_others':
      return `之后${actorNames[blocked.actor_kind]}又改过（第 ${blocked.revision} 版）`
    case 'restored_whole':
      return `之后整份恢复过（第 ${blocked.revision} 版）`
    case 'hierarchy_not_restorable':
      return '层级调整不能单独恢复，可以在历史版本里整份恢复'
  }
}

/** One restore_units command. */
export function restorePayload(batch: RestoreBatch) {
  return {
    expected: batch.expected,
    operations: [
      {
        op: 'restore_units',
        from_revision: batch.from_revision,
        units: batch.units,
      },
    ],
  }
}

export type RestoreOutcome = {
  /** Revisions written, one per batch that went through. */
  written: string[]
  total: number
  /** A batch met someone's newer edit; the rest were not sent. */
  conflict: boolean
  error: string | null
}

/**
 * Sends the batches in order and stops at the first that fails: undoing a
 * run in several batches is not atomic, and what is left must be read again
 * before anything else goes out.
 */
export async function submitBatches(
  batches: readonly RestoreBatch[],
  send: (batch: RestoreBatch) => Promise<{ revision: string }>,
): Promise<RestoreOutcome> {
  const written: string[] = []
  for (const batch of batches) {
    try {
      written.push((await send(batch)).revision)
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409
      return {
        written,
        total: batches.length,
        conflict,
        error: conflict
          ? null
          : err instanceof Error
            ? err.message
            : '请稍后再试',
      }
    }
  }
  return { written, total: batches.length, conflict: false, error: null }
}

/** What the list says after restoring one part (with its name) or undoing the run. */
export function outcomeText(outcome: RestoreOutcome, name?: string, refreshed = true): string {
  const part = outcome.written.length > 0
  const refresh = refreshed ? '清单已重新读取' : '请重试读取清单'
  if (name !== undefined) {
    if (outcome.error) return `没有恢复：${outcome.error}`
    if (outcome.conflict) return `「${name}」刚被修改，没有覆盖，${refresh}`
    return `已恢复「${name}」`
  }
  if (outcome.error)
    return part
      ? `撤销了一部分，其余没有完成：${outcome.error}`
      : `没有撤销：${outcome.error}`
  if (outcome.conflict)
    return part
      ? `撤销了一部分：其余的地方刚被修改，没有覆盖，${refresh}`
      : `这些地方刚被修改，没有撤销，${refresh}`
  return '已撤销本轮的改动'
}
