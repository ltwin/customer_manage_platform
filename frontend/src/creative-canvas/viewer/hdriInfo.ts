import type { Asset } from '../editor/api.ts'

export const spaceLabels = {
  metadata: '文件标记',
  declared: '上传时指定，优先于文件标记',
  assumed: '文件无标记，按默认值解释',
} as const

export function hdriRows(asset: Asset): [string, string][] {
  const payload = asset.content?.payload
  if (asset.kind !== 'hdri' || !payload || !('hdri' in payload)) return []
  const { format, space_source, clamped } = payload.hdri
  const source = spaceLabels[space_source]
  return [
    ['原件格式', format.toUpperCase()],
    ['输入空间', '线性 sRGB'],
    ['空间来源', source],
    ['渲染范围', clamped ? '超出 0 至 60000 的分量会被截断' : '无需截断'],
  ]
}
