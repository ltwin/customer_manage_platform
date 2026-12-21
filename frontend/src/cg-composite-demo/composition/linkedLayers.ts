import type { ImageLayer } from '../../creative-image/api.ts'
import { applyImageOps, type ImageOperation } from '../../creative-image/state/apply.ts'
import type { ImageSession } from '../../creative-image/state/session.ts'
import type { VfxLayerCarrier } from '../vfxTypes.ts'
import { canAdopt } from '../shot.ts'
import type { CompositeResult, UpdateComparison } from './document.ts'
import { layerAppearance, type PreviousPass } from './delivery.ts'
import { layoutIssue, changedInputs, type Inspection, type PassReceipt } from './passGraph.ts'

type Carrier = Extract<VfxLayerCarrier, { kind: 'composite' }>
type Carriers = Record<string, VfxLayerCarrier>
type SameRoot = (a: string | undefined, b: string | undefined) => boolean

// Native undo may restore any published manifest (including a temporary ID
// renamed by the upload queue). Select the receipt belonging to those pixels.
function revision(meta: Carrier, layer: ImageLayer, same: SameRoot) {
  if (same(layer.manifest_root_id, meta.pixelRoot)) return meta.receipt
  return meta.versions?.find((v) => same(layer.manifest_root_id, v.root))?.receipt
}

function lockedInStack(l: ImageLayer, byId: Map<string, ImageLayer>) {
  if (l.locked_all || l.locked_pixels || l.locked_transparency) return true
  const seen = new Set<string>()
  let group = l.parent_id
  while (group && !seen.has(group)) {
    seen.add(group)
    const parent = byId.get(group)
    if (parent?.locked_all) return true
    group = parent?.parent_id ?? null
  }
  return false
}

function moved(l: ImageLayer) {
  return !!(l.transform_source || l.offset_x || l.offset_y)
}

// A single-object render is a snapshot. Do not overwrite either half of a
// body/shadow pair after the artist has painted, moved or locked one half.
export function keepNativeLayers(
  ids: string[],
  layers: readonly ImageLayer[],
  meta: Carriers,
  same: SameRoot,
) {
  const byId = new Map(layers.map((l) => [l.id, l]))
  return ids.some((id) => {
    const l = byId.get(id),
      m = meta[id]
    return (
      l &&
      (lockedInStack(l, byId) ||
        moved(l) ||
        (m?.kind !== '3d-prop' && m?.kind !== '3d-shadow') ||
        !same(l.manifest_root_id, m.pixelRoot))
    )
  })
}

export function linkedLayers(
  layers: readonly ImageLayer[],
  meta: Carriers,
  same: SameRoot,
  inspection?: Inspection,
) {
  const byId = new Map(layers.map((l) => [l.id, l]))
  const rows: PreviousPass[] = []
  for (const l of layers) {
    const m = meta[l.id]
    if (m?.kind !== 'composite' || m.replacedBy?.some((id) => byId.has(id))) continue
    const matched = revision(m, l, same)
    const mode = m.mode ?? 'live'
    const receipt = matched ?? m.receipt
    // A hidden version from an explicit re-export is archived. A pass made
    // empty by switching off a light can come back when switched on again.
    if (!l.visible && !matched?.vacant) continue
    const locked = lockedInStack(l, byId)
    const protection = !matched ? '像素已手修' : moved(l) ? '位置或变换已手修' : undefined
    const pending =
      receipt && inspection?.[l.id] && mode !== 'independent'
        ? changedInputs(receipt.inputs, inspection[l.id])
        : []
    rows.push({
      id: l.id,
      name: l.name,
      key: m.pass,
      objectId: m.objectId,
      channelId: m.groupId ?? m.lightId,
      members: m.members,
      shadow: m.shadow,
      edited: !!m.appearance && (layerAppearance(l) !== m.appearance || !!protection),
      locked,
      protection,
      receipt,
      pending,
      issue: receipt && layoutIssue(receipt.inputs, pending),
      mode,
    })
  }
  return rows.sort((a, b) => byId.get(b.id)!.order - byId.get(a.id)!.order)
}

export function linkSummary(rows: PreviousPass[]) {
  const changed = rows.filter((row) => row.pending?.length)
  const needRebuild = changed.some(
    (row) => row.pending!.includes('渲染引擎') && row.receipt?.inputs['渲染引擎'],
  )
  const ready = needRebuild
    ? []
    : changed.filter((row) => row.mode === 'live' && !row.locked && !row.protection && !row.issue)
  return { changed: changed.length, ready: ready.length, needRebuild }
}

function remember(meta: Carrier, root: string, receipt: PassReceipt, same: SameRoot) {
  const previous =
    meta.pixelRoot && meta.receipt
      ? [{ root: meta.pixelRoot, receipt: meta.receipt }, ...(meta.versions ?? [])]
      : (meta.versions ?? [])
  return { ...meta, pixelRoot: root, receipt, versions: previous.filter((v) => !same(v.root, root)) }
}

type Stage = (blob: Blob) => Promise<{ decoded: { width: number; height: number }; manifestID: string }>

// Prepare identical native operations for an isolated preview or a single undoable write.
async function prepareUpdate(
  result: CompositeResult,
  session: ImageSession,
  meta: Carriers,
  stage: Stage,
  roots: string[],
) {
  if (!result.sync) throw Error('缺少关联更新范围')
  const ops: ImageOperation[] = []
  const updated: Carriers = {}
  const ids: string[] = []
  const same: SameRoot = (a, b) => session.samePixelRoot(a, b)
  function check() {
    const snapshot = session.snapshot()
    if (
      !snapshot.projected ||
      !result.revision ||
      !canAdopt(result.revision, snapshot.base?.revision, !!snapshot.pendingCount || !!session.pendingStrokes)
    )
      throw Error('2D 画面已变化，已保留编辑。请重新同步。')
    return snapshot.projected
  }
  const { layers } = check()
  const allowed = new Map(linkedLayers(layers, meta, same).map((p) => [p.id, p]))
  for (const next of result.layers) {
    const id = next.layerId
    const current = id && allowed.get(id)
    if (
      !id ||
      !current ||
      !next.receipt ||
      current.key !== next.key ||
      current.mode === 'independent' ||
      current.locked ||
      current.protection
    )
      throw Error('关联图层已变化，已保留当前版本')
    const m = meta[id]
    if (m?.kind !== 'composite') throw Error('找不到关联图层')
    const { manifestID, decoded } = await stage(next.blob)
    roots.push(manifestID)
    ops.push({
      op: 'set_layer_pixels',
      id,
      manifest_root_id: manifestID,
      pixel_bounds: { x: 0, y: 0, ...decoded },
    })
    if (!!current.receipt?.vacant !== !!next.receipt.vacant)
      ops.push({ op: 'update_layers', layers: [{ id, visible: !next.receipt.vacant }] })
    updated[id] = remember(m, manifestID, next.receipt, same)
    ids.push(id)
  }
  for (const { id, receipt } of result.sync.unchanged) {
    const m = meta[id]
    const root = layers.find((l) => l.id === id)?.manifest_root_id
    if (m?.kind === 'composite' && root) updated[id] = remember(m, root, receipt, same)
  }
  return { check, ops, ids, updated }
}

export async function compareLinkedLayers(
  result: CompositeResult,
  session: ImageSession,
  meta: Carriers,
  stage: Stage,
  capture: (layers: ImageLayer[]) => Promise<string>,
): Promise<UpdateComparison> {
  const roots: string[] = []
  try {
    const { check, ops } = await prepareUpdate(result, session, meta, stage, roots)
    const original = check()
    const before = await capture(original.layers)
    const after = ops.length ? await capture(applyImageOps(check(), ops).layers) : before
    check()
    return { before, after, result }
  } finally {
    session.discardStagedRoots(roots)
  }
}

export async function commitLinkedLayers(
  result: CompositeResult,
  session: ImageSession,
  meta: Carriers,
  stage: Stage,
) {
  const roots: string[] = []
  try {
    const { check, ops, ids, updated } = await prepareUpdate(result, session, meta, stage, roots)
    check()
    if (ops.length) await session.commitOps({ label: '同步 3D 关联 · ' + ids.length + ' 层', ops })
    return { ids, updated }
  } catch (error) {
    session.discardStagedRoots(roots)
    throw error
  }
}
