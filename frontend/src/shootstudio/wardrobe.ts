import { useEffect, useState } from 'react'
import type { Marker } from '../creative-scene/api.ts'
import { read, type CanvasNode, type Canvas, type Content } from '../creative-canvas/editor/api.ts'
import type { Versions } from '../creative-canvas/editor/versionCache.ts'
import { looksOn, pinnedIn, type PinnedStyle } from '../shootroom/looks.ts'
import { characterOf } from '../creative-canvas/assets/character.ts'

async function fromVersion(c: Canvas, id: string, rev: string): Promise<CanvasNode | undefined> {
  const n = c.nodes.find((n) => n.id === id && n.metadata.type_key === 'core.character')
  if (!n) return
  const versions = await read<Versions>(
    '/canvases/' + encodeURIComponent(c.id) + '/nodes/' + encodeURIComponent(id) + '/versions',
  )
  if (!versions.items.some((item) => item.content_revision_id === rev)) return
  const content = await read<Content>('/content-revisions/' + encodeURIComponent(rev))
  const char = characterOf(content)
  if (content.id !== rev || !char) return
  return {
    ...n,
    metadata: { ...n.metadata, title: char.name + ' · 原修订' },
    data: { ...n.data, content_revision_id: rev },
    content,
  }
}

export async function inWardrobe(c: Canvas, marker: Marker, ref?: string, pin?: PinnedStyle) {
  const cast = marker.cast_refs
  if (!cast?.length) return (!pin && !ref) || (!!ref && pinnedIn(c, ref, pin))
  if (!pin || !ref) return false
  const origin = cast.find((x) => x.node_id === pin.node)
  if (!origin) return false
  if (!pin.previous) return pinnedIn(c, ref, pin)
  if (pin.character !== origin.revision_id) return false
  const n = await fromVersion(c, pin.node, pin.character)
  return !!n && pinnedIn({ ...c, nodes: [n] }, ref, pin)
}

export function useWardrobe(c: Canvas, marker?: Marker) {
  const cast = marker?.cast_refs
  const [past, load] = useState(false)
  const [archive, set] = useState<{ key: string; nodes: CanvasNode[] }>()
  const key = c.id + '/' + marker?.id + '/' + JSON.stringify(cast)
  const restricted = !!cast?.length
  const nodes = restricted ? c.nodes.filter((n) => cast.some((x) => x.node_id === n.id)) : c.nodes
  const changed =
    cast?.filter(
      (x) => !nodes.some((n) => n.id === x.node_id && n.data.content_revision_id === x.revision_id),
    ) ?? []
  const readOld = changed.length > 0 && past
  useEffect(() => {
    if (!readOld || !cast) return
    let live = true
    void Promise.all(cast.map((x) => fromVersion(c, x.node_id, x.revision_id)))
      .then((items) => {
        if (live) set({ key, nodes: items.filter((n): n is CanvasNode => !!n) })
      })
      .catch(() => {
        if (live) set({ key, nodes: [] })
      })
    return () => {
      live = false
    }
  }, [c, cast, key, readOld])
  const old = archive?.key === key ? archive.nodes : undefined
  const available = readOld ? (old ?? []) : nodes
  const choices = looksOn(available)
    .filter((x) => !restricted || x.view.view !== 'detail')
    .map((x) => (readOld ? { ...x, pin: { ...x.pin, previous: true } } : x))
  return {
    restricted,
    choices,
    changed: !!changed.length,
    past: readOld,
    select: load,
    loading: readOld && !old,
    missing:
      restricted && (!choices.length || cast.some((pin) => !choices.some((x) => x.node.id === pin.node_id))),
  }
}
