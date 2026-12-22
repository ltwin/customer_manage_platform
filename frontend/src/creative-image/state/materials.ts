import { characterOf, characterViewLabel } from '../../creative-canvas/assets/character.ts'
import { read, type Asset, type CanvasNode, type Content } from '../../creative-canvas/editor/api.ts'
import type { MaterialChoice, MaterialPatch, MaterialSource, ProjectMaterial } from '../api.ts'

export const MATERIAL_UNIT = 'cg:materials'
export type Pickable = Required<Pick<MaterialChoice, 'name' | 'content_revision_id' | 'source'>> & {
  description: string
}

export const choiceKey = (v: Pickable | MaterialChoice) =>
  'kind' in v && v.kind === 'entry' ? v.entry_id :
    JSON.stringify([v.source?.asset_id, v.source?.canvas_id, v.source?.node_id, v.source?.card_revision_id,
      v.source?.view_index, v.content_revision_id])

export function projectChoice(entry_id: string, item: ProjectMaterial): MaterialChoice {
  return { kind: 'entry', entry_id, content_revision_id: item.content_revision_id }
}

export function chooseImage(item: Pickable): MaterialChoice {
  return { ...item, kind: 'candidate', entry_id: crypto.randomUUID() }
}

export function addImages(choices: readonly MaterialChoice[]): MaterialPatch[] {
  return choices.map(({ entry_id, name, description, content_revision_id, source }) =>
    ({ intent: 'add', entry_id, name, description, content_revision_id, source }))
}

function fromContent(content: Content | undefined, title: string, origin: Omit<MaterialSource, 'kind'>, note = ''): Pickable[] {
  if (!content) return []
  const name = Array.from(title.trim() || '未命名图片').slice(0, 200).join('')
  if (content.kind === 'image') return [{
    name, description: note, content_revision_id: content.id,
    source: { kind: origin.asset_id ? 'asset_image' : 'canvas_image', ...origin, source_revision_id: content.id },
  }]
  return characterOf(content)?.views.map((v, i) => ({
    name: Array.from(name + ' · ' + characterViewLabel(v.view)).slice(0, 200).join(''),
    description: v.note ?? '', content_revision_id: v.content_revision_id,
    source: { kind: 'character_view', ...origin, card_revision_id: content.id, view: v.view, view_index: i + 1 },
  })) ?? []
}

export function fromNode(canvasID: string, node: CanvasNode): Pickable[] {
  if (!node.content || node.status.content_state !== 'ready' || node.data.content_revision_id !== node.content.id) return []
  return fromContent(node.content, node.metadata.title, { canvas_id: canvasID, node_id: node.id })
}

export function fromAsset(asset: Asset): Pickable[] {
  if (asset.deleted_at || asset.unavailable || asset.content?.id !== asset.content_revision_id) return []
  return fromContent(asset.content, asset.title, { asset_id: asset.id }, asset.description)
}

export function sourceLabel(s?: MaterialSource) {
  if (s?.kind === 'character_view') return (s.asset_id ? '资产库' : '画布') + ' · 设定图 ' + String(s.view_index)
  return s?.kind === 'asset_image' ? '资产库' : s?.kind === 'canvas_image' ? '画布' : '已保存图片'
}

// Always return explicit candidates for a revised card. A view index only
// names an image inside one card revision.
export async function checkSource(s: MaterialSource, canvas: string, nodes: readonly CanvasNode[], signal: AbortSignal) {
  let items: Pickable[] = []
  if (s.asset_id) {
    const asset = await read<Asset>('/assets/' + encodeURIComponent(s.asset_id), signal)
    if (asset.kind === 'character' && !asset.unavailable && (!asset.content || asset.content.truncated)) {
      asset.content = await read<Content>('/content-revisions/' + encodeURIComponent(asset.content_revision_id), signal)
    }
    items = fromAsset(asset)
  } else {
    const node = nodes.find(n => s.canvas_id === canvas && s.node_id === n.id)
    if (node) items = fromNode(canvas, node)
  }
  return items.filter(item => s.kind !== 'character_view' || s.card_revision_id !== item.source.card_revision_id ||
    item.source.view_index === s.view_index && item.source.view === s.view)
}

export function matchesMaterial(item: Pick<ProjectMaterial, 'name' | 'description'>, text: string) {
  return (item.name + '\n' + item.description).toLocaleLowerCase().includes(text.trim().toLocaleLowerCase())
}
