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
  return content && 'character' in content.payload
    ? content.payload.character
    : undefined
}

export function characterIdentity(
  card: NonNullable<api.Asset['character']>,
): string {
  return [card.ip?.name, card.work, card.variant].filter(Boolean).join(' · ')
}

export type CharacterViewerSlide = {
  key: string
  content_revision_id: string
  label: string
  note?: string
  kind: 'view' | 'source'
}

export function characterViewerSlides(
  character: Character | undefined,
): CharacterViewerSlide[] {
  if (!character) return []
  const views: CharacterViewerSlide[] = character.views.map((view, index) => ({
    key: `view:${index}:${view.content_revision_id}`,
    content_revision_id: view.content_revision_id,
    label: `${characterViewLabel(view.view)}${index === 0 ? ' · 封面' : ''}`,
    ...(view.note ? { note: view.note } : {}),
    kind: 'view',
  }))
  const sources: CharacterViewerSlide[] = (character.sources ?? []).map(
    (source, index) => ({
      key: `source:${index}:${source.content_revision_id}`,
      content_revision_id: source.content_revision_id,
      label: `原始素材 ${index + 1}`,
      kind: 'source',
    }),
  )
  return [...views, ...sources]
}
