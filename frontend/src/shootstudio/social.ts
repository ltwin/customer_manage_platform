import { pictures, type Sheet, type Reference } from './research.ts'
import type { Selection } from './choices.ts'

export type TopicGroup = { id: string; label: string }
export type Topic = {
  platform: string
  query: string
  id?: string
  groups?: string[]
  purpose?: string
  search_id?: string
}
export type SocialPage = {
  batch?: {
    page?: number
    reason?: string
    delivered?: number
    id: string
    limit: number
    total: number
    seen: number
    estimate: number
    reserved: number
    settled?: number
    partial?: boolean
  }
  search_id: string
  next_cursor?: string
  kind?: 'note' | 'image' | 'album'
  sort?: string
  points?: number
  query: string
  platform: string
  items: {
    number: number
    title: string
    author?: string
    board_only?: boolean
    ai?: boolean
    rank?: number
    missing_source?: boolean
    post_id: string
    image_id: string
    width?: number
    height?: number
    likes?: number
    summary?: string
    published?: number
    favorites?: number
  }[]
  run: string
  block: string
}

export function socialGallery(page: SocialPage, seen: Reference[], selections: Selection[]) {
  const sampled = seen.filter((r) => r.search === page.search_id)
  const picks = selections.flatMap((s) =>
    s.items.map((i) => ({ ...i, purpose: s.purpose, selection: s.selection_id })),
  )
  return page.items.map((c) => {
    const options = sampled.filter((r) => r.number === c.number)
    const related = picks.filter((i) =>
      options.some(
        (r) => r.block === i.block && r.run === i.run && i.number === r.number && r.purpose === i.purpose,
      ),
    )
    const selected = related[0]
    const original =
      options.find((r) => !!r.image && !r.region && r.purpose === selected?.purpose) ??
      options.find((r) => !!r.image && !r.region) ??
      options.find((r) => !!r.image) ??
      options[0]
    const fallback: Sheet = {
      run: page.run,
      block: page.block,
      search: page.search_id,
      cells: [
        {
          number: c.number,
          available: false,
          title: c.title,
          page:
            page.platform === 'xiaohongshu' && /^[a-zA-Z0-9_-]+$/.test(c.post_id)
              ? 'https://www.xiaohongshu.com/explore/' + c.post_id
              : '',
        },
      ],
    }
    return {
      ...(original ?? pictures([fallback])[0]),
      author: c.author,
      query: page.query,
      unseen: !options.length,
      purpose: selected?.purpose ?? original?.purpose,
      selection: selected?.selection,
      use: related.map((r) => r.use).join(' · ') || undefined,
    }
  })
}
