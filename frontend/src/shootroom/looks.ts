import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  characterOf,
  characterViewLabel,
  styleNames,
  viewGroups,
  type CharacterStyle,
  type View,
} from '../creative-canvas/assets/character.ts'

export type PinnedStyle = {
  previous?: boolean
  node: string
  character: string
  style: CharacterStyle
  angle: View['view']
}
export type Choice = {
  key: string
  image: string
  title: string
  pin: PinnedStyle
  node: CanvasNode
  view: View
}
export function looksOn(nodes: CanvasNode[]) {
  return nodes.flatMap((node) => {
    const character = characterOf(node.content)
    const revision = node.data.content_revision_id
    if (
      node.metadata.type_key !== 'core.character' ||
      !character ||
      !revision ||
      node.content?.id !== revision
    )
      return []
    return viewGroups(character).flatMap(({ style, views }) =>
      views.map((view) => ({
        key: [node.id, revision, style, view.content_revision_id].join('/'),
        image: view.content_revision_id,
        node,
        view,
        title: [character.name, character.variant, styleNames[style], characterViewLabel(view.view)]
          .filter(Boolean)
          .join(' · '),
        pin: { node: node.id, character: revision, style, angle: view.view },
      })),
    )
  })
}
export function pinnedIn(c: Canvas, image: string, pin?: PinnedStyle) {
  if (!pin)
    return c.nodes.some((n) => n.data.content_revision_id === image && n.metadata.type_key === 'core.image')
  return looksOn(c.nodes).some(
    (x) =>
      x.image === image &&
      x.pin.node === pin.node &&
      x.pin.character === pin.character &&
      x.pin.style === pin.style &&
      x.pin.angle === pin.angle,
  )
}
export const styleLabel = (pin: PinnedStyle) => styleNames[pin.style] + ' · ' + characterViewLabel(pin.angle)
