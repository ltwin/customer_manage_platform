import type { ImageLayer } from '../../creative-image/api.ts'
import { applyImageOps, type ImageOperation } from '../../creative-image/state/apply.ts'
import type { ImageSession } from '../../creative-image/state/session.ts'
import type { VfxLayerCarrier } from '../vfxTypes.ts'
import { canAdopt } from '../shot.ts'
import type { CompositeResult, UpdateComparison } from './document.ts'
import { layerAppearance, type PreviousPass } from './delivery.ts'
import { lockedInStack, renderReplacement } from './layerNodes.ts'
import { layoutIssue, changedInputs, type Inspection } from './passGraph.ts'

type Carriers = Record<string, VfxLayerCarrier>
type SameRoot = (a: string | undefined, b: string | undefined) => boolean

function sourceRoot(l: ImageLayer) {
  return l.transform_source?.manifest_root_id ?? l.manifest_root_id
}

// A single-object render is a snapshot. Do not overwrite either half of a
// body/shadow pair after the artist has detached or locked one half.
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
        l.demo_node?.type === 'raster' ||
        (m?.kind !== '3d-prop' && m?.kind !== '3d-shadow') ||
        !same(sourceRoot(l), m.pixelRoot))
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
    const node = l.demo_node
    if (node?.type !== 'renderPass' || node.archived || m?.kind !== 'composite') continue
    const matched = same(sourceRoot(l), m.pixelRoot) ? m.receipt : undefined
    const mode = node.frozen ? 'frozen' : 'live'
    const receipt = m.receipt
    // A hidden version from an explicit re-export is archived. A pass made
    // empty by switching off a light can come back when switched on again.
    if (!l.visible && !matched?.vacant) continue
    const locked = lockedInStack(l, byId)
    const protection = !matched ? '像素与渲染记录不一致' : undefined
    const pending = receipt && inspection?.[l.id] ? changedInputs(receipt.inputs, inspection[l.id]) : []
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
    if (!id || !current || !next.receipt || current.key !== next.key || current.locked || current.protection)
      throw Error('关联图层已变化，已保留当前版本')
    const m = meta[id]
    if (m?.kind !== 'composite') throw Error('找不到关联图层')
    const { manifestID, decoded } = await stage(next.blob)
    roots.push(manifestID)
    const layer = layers.find((l) => l.id === id)!
    const node = layer.demo_node
    if (node?.type !== 'renderPass') throw Error('关联已解除')
    const source = crypto.randomUUID()
    ops.push(renderReplacement(layer, manifestID, decoded))
    ops.push({
      op: 'update_layers',
      layers: [
        {
          id,
          demo_node: { ...node, source },
          ...(!!current.receipt?.vacant !== !!next.receipt.vacant && { visible: !next.receipt.vacant }),
        },
      ],
    })
    updated[source] = { ...m, pixelRoot: manifestID, receipt: next.receipt }
    ids.push(id)
  }
  for (const { id, receipt } of result.sync.unchanged) {
    const m = meta[id]
    const node = layers.find((l) => l.id === id)?.demo_node
    if (m?.kind === 'composite' && node?.type === 'renderPass') updated[node.source] = { ...m, receipt }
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
    if (ops.length)
      await session.commitOps({ contentWrite: 'render', label: '同步 3D 关联 · ' + ids.length + ' 层', ops })
    return { ids, updated }
  } catch (error) {
    session.discardStagedRoots(roots)
    throw error
  }
}
