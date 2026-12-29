import type { components } from '../../api/schema'
import type { Asset } from '../editor/api.ts'

// Pure assembly metadata formatter for AssetInfoPanel, AssetInspector, and
// AssetPanel. Strictly zero `three` imports so library pages stay light.

type AssemblyBrief = components['schemas']['CreativeAssemblyBrief']
type AssemblyPayload = components['schemas']['CreativeAssemblyPayload']
type AssemblyPreviewPayload = components['schemas']['CreativeAssemblyPreviewPayload']

const kindLabels: Record<string, string> = {
  model_instance: '模型',
  primitive: '基础体',
  light: '灯光',
  camera: '摄像机',
  volume: '体积',
  group: '分组',
}

const kindOrder = ['model_instance', 'primitive', 'light', 'camera', 'volume', 'group'] as const

const mountLabels: Record<string, string> = {
  floor: '贴地',
  wall: '贴墙',
  ceiling: '吊顶',
  free: '自由',
}

export function assemblyPayloadOf(
  content: Asset['content'],
): AssemblyPayload | AssemblyPreviewPayload | undefined {
  const payload = content?.payload
  return payload && 'assembly' in payload ? payload.assembly : undefined
}

export function isFullAssemblyPayload(
  a: AssemblyPayload | AssemblyPreviewPayload | undefined,
): a is AssemblyPayload {
  return !!a && 'objects' in a && Array.isArray(a.objects)
}

export function formatKindCounts(counts: Readonly<Record<string, number>>): string {
  const parts: string[] = []
  const seen = new Set<string>()
  for (const k of kindOrder) {
    const n = counts[k] ?? 0
    if (n > 0) {
      parts.push(`${n} ${kindLabels[k] ?? k}`)
      seen.add(k)
    }
  }
  for (const [k, n] of Object.entries(counts)) {
    if (!seen.has(k) && n > 0) parts.push(`${n} ${kindLabels[k] ?? k}`)
  }
  return parts.join(' · ')
}

export function formatAssemblySize(size: readonly number[] | undefined): string {
  if (!size || size.length < 3) return ''
  return `${size[0]!.toFixed(2)} × ${size[1]!.toFixed(2)} × ${size[2]!.toFixed(2)} m`
}

export function formatAssemblySummary(brief: AssemblyBrief | undefined): string {
  if (!brief) return ''
  const parts: string[] = [`${brief.object_count} 件`]
  const kinds = formatKindCounts(brief.kind_counts)
  if (kinds) parts.push(kinds)
  const dims = formatAssemblySize(brief.size_m)
  if (dims) parts.push(dims)
  return parts.join(' · ')
}

export function assemblyRows(asset: Asset): [string, string | number][] {
  if (asset.kind !== 'assembly') return []
  const payload = assemblyPayloadOf(asset.content)
  const brief = asset.assembly

  let objectCount = brief?.object_count
  let kindCounts: Record<string, number> | undefined = brief?.kind_counts
  let modelCount = brief?.model_count
  let sizeM = brief?.size_m
  let mount = brief?.mount
  let source = brief?.source

  if (payload) {
    mount ??= payload.mount
    source ??= payload.source
    if (!sizeM && payload.bounds.min.length === 3 && payload.bounds.max.length === 3) {
      sizeM = [
        Math.max(0, payload.bounds.max[0]! - payload.bounds.min[0]!),
        Math.max(0, payload.bounds.max[1]! - payload.bounds.min[1]!),
        Math.max(0, payload.bounds.max[2]! - payload.bounds.min[2]!),
      ]
    }
    if ('object_count' in payload) {
      objectCount ??= payload.object_count
      kindCounts ??= payload.kind_counts
      modelCount ??= payload.model_count
    } else if (isFullAssemblyPayload(payload)) {
      objectCount ??= payload.objects.length
      if (!kindCounts) {
        const counts: Record<string, number> = {}
        for (const o of payload.objects) counts[o.kind] = (counts[o.kind] ?? 0) + 1
        kindCounts = counts
      }
      if (modelCount === undefined) {
        const revs = new Set<string>()
        for (const o of payload.objects) {
          if (o.kind === 'model_instance' && o.model?.content_revision_id) {
            revs.add(o.model.content_revision_id)
          }
        }
        modelCount = revs.size
      }
    }
  }

  const rows: [string, string | number][] = []
  if (objectCount !== undefined) rows.push(['物件数', objectCount])
  if (kindCounts) {
    const breakdown = formatKindCounts(kindCounts)
    if (breakdown) rows.push(['组成', breakdown])
  }
  const dims = formatAssemblySize(sizeM)
  if (dims) rows.push(['尺寸', dims])
  if (mount) rows.push(['安放方式', mountLabels[mount] ?? mount])
  if (modelCount !== undefined && modelCount > 0) rows.push(['引用模型', `${modelCount} 个`])

  if (asset.assembly_models) {
    const entries = Object.values(asset.assembly_models)
    const unavailable = entries.filter((m) => !m?.usable).length
    if (unavailable > 0) {
      rows.push(['可用状态', `含 ${unavailable} 个不可用模型，无法完整放入场景`])
    }
  }
  if (source?.document_id) rows.push(['来源场景', source.document_id])
  return rows
}
