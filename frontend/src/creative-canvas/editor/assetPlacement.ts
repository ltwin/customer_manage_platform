import type { Asset, CanvasNode, GraphAction } from './api.ts'
export function layeredAssetSource(node: CanvasNode) {
  const summary = node.document_summary as { image?: { revision?: string; source_pending?: boolean } } | null
  return summary?.image
}

export const assetGap = 40
export const assetWidth = 300
export const posePlacementNotice = '姿态只能用到 3D 场景里的带骨骼角色上'
export const assemblyPlacementNotice = '组合资产只能放进 3D 场景'
export const hasPoseAsset = (assets: readonly Asset[]) => assets.some((asset) => asset.kind === 'pose')
export const hasAssemblyAsset = (assets: readonly Asset[]) => assets.some((asset) => asset.kind === 'assembly')
export const isDownloadableAsset = (a: Asset) => a.kind !== 'character' && a.kind !== 'assembly' && a.kind !== 'layered_image'
/** 能放到画布上的素材；模型、材质、姿态与组合资产只能用在 3D 场景。 */
export type CanvasAsset = Asset & {
  kind: Exclude<Asset['kind'], 'model' | 'material' | 'pose' | 'assembly' | 'hdri'>
}
export const isCanvasAsset = (a: Asset): a is CanvasAsset =>
  a.kind !== 'model' && a.kind !== 'material' && a.kind !== 'pose' && a.kind !== 'assembly' && a.kind !== 'hdri'
export const acceptsCharacterReference = (typeKey: string) =>
  typeKey === 'core.image' || typeKey === 'core.video'

/** 两个入口共用同一份素材引用；尺寸仍由画布按内容原始比例生成。 */
export function assetActions(
  assets: CanvasAsset[],
  ids: string[],
  at: (index: number, asset: CanvasAsset) => { x: number; y: number },
): GraphAction[] {
  return assets.map((asset, i) => ({
    type: 'add_node',
    node_id: ids[i]!,
    type_key: `core.${asset.kind}`,
    title: asset.title,
    ...at(i, asset),
    asset: {
      asset_id: asset.id,
      expected_asset_revision: asset.revision,
      content_revision_id: asset.content_revision_id,
    },
  }))
}
