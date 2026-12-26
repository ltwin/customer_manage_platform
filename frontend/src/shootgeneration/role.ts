import {
  type Character,
  type CharacterStyle,
  type View,
  characterOf,
  setViews,
  viewGroups,
} from '../creative-canvas/assets/character.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { linkTo, type Research, suggestedCard } from '../shootroom/study.ts'

export const targetStyles = ['cel', 'cg', 'realistic'] as const
export type TargetStyle = (typeof targetStyles)[number]
export function targetStyle(style?: CharacterStyle): TargetStyle {
  return style && style !== 'unclassified' ? style : 'cg'
}

// Keep performance intent, scene constraints, search titles and unverified
// pictures out of the character. Only the accepted original inputs travel.
export function researchedRole(r: Research, originals = r.referenceIds ?? []): Character {
  const c = suggestedCard(
    r,
    originals
      .map((id) => r.referenceURLs?.[id] ?? '')
      .map(linkTo)
      .filter(Boolean),
  )
  const ids = Array.from(new Set(originals.filter((id) => id && id !== r.turnaround)))
  return {
    ...c,
    appearance: r.appearance.trim(),
    name: r.name.trim(),
    variant: r.variant.trim(),
    sources: ids.map((content_revision_id) => ({ content_revision_id })),
    ...(r.turnaround
      ? {
          views: [
            {
              view: 'turnaround' as const,
              content_revision_id: r.turnaround,
              provenance: 'unknown' as const,
            },
          ],
        }
      : {}),
  }
}

export function matchingRole(nodes: CanvasNode[], r: Research) {
  return nodes.find((n) => {
    const c = characterOf(n.content)
    return (
      n.metadata.type_key === 'core.character' &&
      n.status.content_state !== 'unavailable' &&
      c &&
      c.name === r.name &&
      (!r.ip || !c.ip || c.ip.name === r.ip) &&
      (!r.variant || r.variant === c.variant) &&
      viewGroups(c).some(
        (g) =>
          (r.style === 'unclassified' || g.style === r.style) && g.views.some((v) => v.view !== 'detail'),
      )
    )
  })
}

export function withSheet(
  draft: Character,
  id: string,
  style: TargetStyle,
  generated: boolean,
  missing: string,
  base?: Character,
  angle: View['view'] = 'turnaround',
): Character {
  if (!id || !draft.name.trim() || !draft.appearance.trim()) throw Error('还需要助手核对造型资料与设定图。')
  if ((generated && angle !== 'turnaround') || angle === 'detail') throw Error('请核对出镜造型的主视角。')
  const note = generated
    ? missing
      ? '生成推演 · ' + missing
      : '生成设定图，按参考推演'
    : angle === 'turnaround'
      ? '创作者核对的三视图'
      : '创作者核对的单张造型参考'
  const view: View = {
    view: angle,
    content_revision_id: id,
    provenance: generated ? ('generated' as const) : ('unknown' as const),
    note: [...note].slice(0, 200).join(''),
  }
  const origin = base ?? { ...draft, view_style: style }
  const groups = viewGroups(origin)
  const prior = groups.find((g) => g.style === style)?.views ?? []
  if (groups.some((g) => g.style !== style && g.views.some((v) => v.content_revision_id === id)))
    throw Error('这张图已属于其他画风，请核对。')
  const keep = prior.filter((v) => v.view !== angle && v.content_revision_id !== id)
  if (keep.length >= 4) throw Error('该画风已有四张图，请先决定要保留哪些。')
  const refs = [
    ...new Set([...(base?.sources ?? []), ...draft.sources].map((v) => v.content_revision_id)),
  ].filter((x) => x !== id)
  if (refs.length > 12) throw Error('原始素材超过 12 张，请先整理。')
  const urls = [...new Set([...(base?.source_urls ?? []), ...(draft.source_urls ?? [])])]
  if (urls.length > 10) throw Error('来源链接超过 10 条，请先整理。')
  return {
    ...origin,
    ...setViews(origin, style, [view, ...keep], !base),
    sources: refs.map((content_revision_id) => ({ content_revision_id })),
    source_urls: urls,
  }
}
export function visibleImage(nodes: CanvasNode[], id?: string) {
  return id
    ? nodes.find(
        (n) =>
          n.metadata.type_key === 'core.image' &&
          n.status.content_state !== 'unavailable' &&
          n.content?.kind === 'image' &&
          n.content.id === id &&
          n.data.content_revision_id === id,
      )
    : undefined
}
