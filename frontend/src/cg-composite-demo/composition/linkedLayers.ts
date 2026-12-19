import type { ImageLayer } from '../../creative-image/api.ts'
import type { ImageOperation } from '../../creative-image/state/apply.ts'
import type { ImageSession } from '../../creative-image/state/session.ts'
import type { VfxLayerCarrier } from '../vfxTypes.ts'
import { canAdopt } from '../shot.ts'
import type { CompositeResult } from './document.ts'
import { layerAppearance, type PreviousPass } from './delivery.ts'
import { changedInputs, type Inspection, type PassReceipt } from './passGraph.ts'

type Carrier = Extract<VfxLayerCarrier, { kind: 'composite' }>
type Carriers = Record<string, VfxLayerCarrier>
type SameRoot = (a: string | undefined, b: string | undefined) => boolean

// Native undo may restore any published manifest (including a temporary ID
// renamed by the upload queue). Select the receipt belonging to those pixels.
function revision(meta: Carrier, layer: ImageLayer, same: SameRoot) {
  if (same(layer.manifest_root_id, meta.pixelRoot)) return meta.receipt
  return meta.versions?.find((v) => same(layer.manifest_root_id, v.root))?.receipt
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
    let locked = !!(l.locked_all || l.locked_pixels || l.locked_transparency)
    const seen = new Set<string>()
    let group = l.parent_id
    while (group && !seen.has(group)) {
      seen.add(group)
      const parent = byId.get(group)
      locked ||= !!parent?.locked_all
      group = parent?.parent_id ?? null
    }
    const protection = !matched
      ? '像素已手修'
      : l.transform_source || l.offset_x || l.offset_y
        ? '位置或变换已手修'
        : undefined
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
      pending:
        receipt && inspection?.[l.id] && mode !== 'independent'
          ? changedInputs(receipt.inputs, inspection[l.id].inputs)
          : [],
      issue: inspection?.[l.id]?.issue,
      mode,
    })
  }
  return rows.sort((a, b) => byId.get(b.id)!.order - byId.get(a.id)!.order)
}

function remember(meta: Carrier, root: string, receipt: PassReceipt, same: SameRoot) {
  const previous =
    meta.pixelRoot && meta.receipt
      ? [{ root: meta.pixelRoot, receipt: meta.receipt }, ...(meta.versions ?? [])]
      : (meta.versions ?? [])
  return { ...meta, pixelRoot: root, receipt, versions: previous.filter((v) => !same(v.root, root)) }
}

// One native command changes only the layer pixel references. Keep the stack,
// masks, style, name, visibility, selection and unrelated paint untouched.
export async function commitLinkedLayers(
  result: CompositeResult,
  session: ImageSession,
  meta: Carriers,
  stage: (blob: Blob) => Promise<{ decoded: { width: number; height: number }; manifestID: string }>,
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
    return snapshot.projected.layers
  }
  const layers = check()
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
  check()
  if (ops.length) await session.commitOps({ label: '同步 3D 关联 · ' + ids.length + ' 层', ops })
  return { ids, updated }
}
