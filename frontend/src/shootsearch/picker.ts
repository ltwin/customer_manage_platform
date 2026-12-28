import type { SocialPage } from '../shootstudio/social.ts'
import { socialGallery } from '../shootstudio/social.ts'
import type { Reference } from '../shootstudio/research.ts'
import type { Selection } from '../shootstudio/choices.ts'

export type Order = 'default' | 'recommended' | 'likes' | 'favorites'
export type Shape = 'any' | 'wide' | 'tall' | 'square'
export const orders: Record<Order, string> = {
  default: '综合排序',
  recommended: '助手推荐优先',
  likes: '最多点赞',
  favorites: '最多收藏',
}
export const shapes: Record<Shape, string> = { any: '全部画幅', wide: '横图', tall: '竖图', square: '方图' }
export const maxPicks = 8
export type Photo = {
  id: string
  page: SocialPage
  number: number
  title: string
  author?: string
  aspect: number
  likes?: number
  post?: string
  summary?: string
  published?: number
  favorites?: number
  use?: string
  link: string
  sample?: Reference
}
export type Draft = {
  origins?: Record<string, string>
  ids: string[]
  note: string
  notes: Record<string, string>
}
export const handle = (p: SocialPage) => ({
  search_id: p.search_id,
  query: p.query,
  platform: p.platform,
  run: p.run,
  block: p.block,
})
export const locator = (r: Photo) => ({ ...handle(r.page), number: r.number, image_id: r.id })
export const keyOf = (q: string) => q.trim().replace(/\s+/g, ' ')
export function collect(pages: SocialPage[], seen: Reference[], choices: Selection[]) {
  const pool = new Map<string, Photo>()
  for (const page of pages) {
    const views = socialGallery(page, seen, choices)
    for (const [index, x] of page.items.entries()) {
      const id = x.image_id,
        prev = pool.get(id),
        v = views[index]
      const use = prev?.use || v.use
      if (prev) {
        prev.use = use
        continue
      }
      pool.set(id, {
        id,
        page,
        number: x.number,
        title: x.title || page.query,
        author: x.author,
        aspect: x.width && x.height ? x.width / x.height : 1,
        likes: x.likes,
        post: x.post_id,
        summary: x.summary,
        published: x.published,
        favorites: x.favorites,
        use,
        link: v.page,
        sample: v.image ? v : undefined,
      })
    }
  }
  return [...pool.values()]
}
export const aspect = (i: Photo): Shape => (i.aspect > 1.03 ? 'wide' : i.aspect < 0.97 ? 'tall' : 'square')
export function sorted(pool: Photo[], order: Order, shape: Shape) {
  const list = pool.filter((x) => shape === 'any' || shape === aspect(x))
  if (order === 'likes' || order === 'favorites') list.sort((a, b) => (b[order] ?? -1) - (a[order] ?? -1))
  if (order === 'recommended') list.sort((a, b) => Number(!!b.use) - Number(!!a.use))
  return list
}
export function chosen(pool: Photo[], ids: string[]) {
  const byId = new Map(pool.map((x) => [x.id, x]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}
export function message(photos: Photo[], draft: Draft) {
  return [
    '我选择了以下搜索结果',
    ...photos.map(
      (p, i) =>
        '图片 ' + (i + 1) + ' · ' + (draft.notes[p.id]?.trim() || p.use || '请看图判断适合借鉴的部分'),
    ),
    draft.note.trim(),
  ]
    .filter(Boolean)
    .join('\n')
}
