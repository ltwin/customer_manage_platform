import type { components } from '../../api/schema'
import type * as api from '../editor/api.ts'

export type Character = components['schemas']['CreativeCharacterPayload']

export const characterViews = [
  { value: 'front', label: '正面' },
  { value: 'three_quarter', label: '四分之三侧' },
  { value: 'side', label: '侧面' },
  { value: 'back', label: '背面' },
  { value: 'face', label: '脸部特写' },
  { value: 'full_body', label: '全身' },
  { value: 'detail', label: '细节' },
  { value: 'turnaround', label: '设定图' },
  { value: 'other', label: '其他' },
] as const satisfies ReadonlyArray<{
  value: Character['views'][number]['view']
  label: string
}>

export const characterViewLabel = (view: Character['views'][number]['view']) =>
  characterViews.find((item) => item.value === view)?.label ?? view

export function characterOf(content?: api.Content): Character | undefined {
  return content && 'character' in content.payload ? content.payload.character : undefined
}

export function characterIdentity(card: NonNullable<api.Asset['character']>): string {
  return [card.ip?.name, card.work, card.variant].filter(Boolean).join(' · ')
}

export type CharacterStyle = NonNullable<Character['view_style']>
export type ViewGroup = NonNullable<Character['style_groups']>[number]
export type View = Character['views'][number]
export const styleNames: Record<CharacterStyle, string> = {
  cel: '2D 赛璐璐',
  cg: '半写实 CG',
  realistic: '写实摄影',
  unclassified: '未标画风',
}
export const sourceNames: Record<NonNullable<View['provenance']>, string> = {
  unknown: '来源待核',
  official: '官方资料',
  practical: '实物照片',
  interpretation: '创作改编',
  generated: '生成推演',
}
export type CardImages = Pick<Character, 'views' | 'view_style' | 'style_groups'>
export function viewGroups(card: CardImages): ViewGroup[] {
  return [{ style: card.view_style ?? 'unclassified', views: card.views }, ...(card.style_groups ?? [])]
}
export const allViews = (card: CardImages) => viewGroups(card).flatMap((g) => g.views)
export function setViews(
  card: CardImages,
  style: CharacterStyle,
  views: View[],
  primary = false,
): CardImages {
  const [first, ...others] = viewGroups(card)
  const rest = others.filter((g) => g.style !== style && g.views.length)
  let main = first
  if (first.style === style) main = { style, views }
  else if (views.length) {
    if (primary || !first.views.length) {
      main = { style, views }
      if (first.views.length) rest.unshift(first)
    } else rest.push({ style, views })
  }
  if (!main.views.length) main = rest.shift() ?? main
  return { view_style: main.style, views: main.views, style_groups: rest.length ? rest : undefined }
}
export function missingViews(views: View[]) {
  const angles = views.map((v) => v.view)
  if (angles.includes('turnaround')) return '整合设定图 · 请核对包含的视角'
  const gaps = (['front', 'side', 'back'] as const).filter((a) => !angles.includes(a)).map(characterViewLabel)
  return !gaps.length ? '正侧背齐全' : '待补 ' + gaps.join('、')
}
export type CharacterViewerSlide = {
  key: string
  content_revision_id: string
  label: string
  note?: string
  kind: 'view' | 'source'
}

export function characterViewerSlides(character: Character | undefined): CharacterViewerSlide[] {
  if (!character) return []
  const views: CharacterViewerSlide[] = viewGroups(character).flatMap((group, slot) =>
    group.views.map((view, index) => ({
      key: `view:${slot ? slot + '-' : ''}${index}:${view.content_revision_id}`,
      content_revision_id: view.content_revision_id,
      label:
        (character.view_style || slot ? styleNames[group.style] + ' · ' : '') +
        characterViewLabel(view.view) +
        (index === 0 && !slot ? ' · 封面' : ''),
      ...(view.note ? { note: view.note } : {}),
      kind: 'view' as const,
    })),
  )
  const sources: CharacterViewerSlide[] = (character.sources ?? []).map((source, index) => ({
    key: `source:${index}:${source.content_revision_id}`,
    content_revision_id: source.content_revision_id,
    label: `原始素材 ${index + 1}`,
    kind: 'source',
  }))
  return [...views, ...sources]
}
