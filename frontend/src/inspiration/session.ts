import type { SocialPage } from '../shootstudio/social.ts'
import type { Photo, Shape } from '../shootsearch/picker.ts'
import { aspect, collect } from '../shootsearch/picker.ts'

export const ranks = {
  general: '综合',
  like_count_descending: '最多点赞',
  collect_count_descending: '最多收藏',
  time_descending: '最新发布',
  image: '单图',
}
export type Rank = keyof typeof ranks
export const rankOf = (p: SocialPage): Rank =>
  p.kind === 'note' && p.sort && Object.hasOwn(ranks, p.sort) ? (p.sort as Rank) : 'image'
export const brand = (platform: string) => (platform === 'pinterest' ? 'Pinterest' : '小红书')
export const batchKey = (query: string, rank: Rank, platform = 'xiaohongshu') =>
  JSON.stringify([platform, query, rank])
export function pageQuery(query: string, rank: Rank, platform = 'xiaohongshu') {
  if (platform === 'pinterest') rank = 'image'
  return {
    platform,
    query,
    type: rank === 'image' ? 'image' : 'note',
    sort: rank === 'image' ? '' : rank,
  }
}
export function gallery(pages: SocialPage[], initial: Photo[]) {
  const map = new Map(initial.map((i) => [i.id, i]))
  for (const item of collect(pages, [], [])) if (!map.has(item.id)) map.set(item.id, item)
  return map
}
export function stream(pages: SocialPage[], pool: Map<string, Photo>, shape: Shape) {
  const seen = new Set<string>()
  const out: Photo[] = []
  for (const page of pages)
    for (const x of page.items) {
      const item = pool.get(x.image_id)
      if (item && !seen.has(item.id) && (shape === 'any' || aspect(item) === shape)) {
        seen.add(item.id)
        out.push(item)
      }
    }
  return out
}
export function layout(photos: Photo[], width: number) {
  const columns = Math.max(
    2,
    Math.min(Math.max(photos.length, Math.ceil(width / 375)), Math.floor((width + 14) / 218)),
  )
  const gap = width < 540 ? 10 : 16
  const w = Math.max(1, (width - gap * (columns - 1)) / columns)
  const ends = Array<number>(columns).fill(0)
  const tiles = photos.map((photo, i) => {
    const c = ends.indexOf(Math.min(...ends))
    const height = Math.round(w / Math.max(0.18, Math.min(6, photo.aspect)))
    const y = ends[c]
    ends[c] += height + 61 + gap
    return { photo, i, x: c * (w + gap), y, w, height }
  })
  return { tiles, height: Math.max(...ends) }
}
export function inView(tile: { y: number; height: number }, top: number, height: number) {
  return tile.y + tile.height + 61 >= top - 460 && tile.y < top + height + 460
}
export type Memory = {
  platform?: string
  pinQueries?: string[]
  shapes?: Record<string, Shape>
  sites?: Record<string, { current: string; shape: Shape }>
  hideAI?: boolean
  showSimilar?: boolean
  current: string
  ranks: Record<string, Rank>
  positions: Record<string, number>
  shape: Shape
  queries: string[]
}
export const fresh = (): Memory => ({ current: '', ranks: {}, positions: {}, shape: 'any', queries: [] })
export const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)))
export const expired = (since: number) => Date.now() - since > 8 * 3600 * 1000

// Persist only public results and opaque handles. One transaction per page
// keeps scroll updates independent of the number of previous results.
type Stored = { scope: string; at: number; page: SocialPage }
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('eurika.inspiration', 1)
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore('pages', { autoIncrement: true })
      s.createIndex('scope', 'scope')
      s.createIndex('at', 'at')
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
export async function savedPages(scope: string): Promise<SocialPage[]> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pages', 'readwrite'),
      s = tx.objectStore('pages')
    const cursor = s.index('at').openCursor(IDBKeyRange.upperBound(Date.now() - 8 * 3600 * 1000))
    cursor.onsuccess = () => {
      const c = cursor.result
      if (c) {
        c.delete()
        c.continue()
      }
    }
    const r = s.index('scope').getAll(scope)
    tx.oncomplete = () => {
      db.close()
      resolve((r.result as Stored[]).filter((x) => !expired(x.at)).map((x) => x.page))
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error)
    }
  })
}
export async function savePage(scope: string, page: SocialPage) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('pages', 'readwrite')
    tx.objectStore('pages').add({ scope, at: Date.now(), page })
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error)
    }
  })
}
