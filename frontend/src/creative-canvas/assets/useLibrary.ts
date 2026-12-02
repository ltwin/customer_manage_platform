import { useCallback, useEffect, useRef, useState } from 'react'
import type { components } from '../../api/schema'
import { ApiError } from '../../api/transport.ts'
import * as api from '../editor/api.ts'
import { errorMessage } from '../editor/queue.ts'
import { readCache, readStamp } from '../editor/readCache.ts'
import { listPath, type LibraryQuery } from './query.ts'

export type Usage = components['schemas']['CreativeLibraryUsage']
export type Facets = components['schemas']['CreativeAssetFacets']
export type LibraryCatalog = {
  hierarchy: string
  tagHierarchy: string
  groups: api.Group[]
  counts: Record<string, number>
  tags: api.Tag[]
  categories: api.Category[]
  usage: Usage | null
}

const PAGE = 60

// 页面重挂载时先显示上次的目录和首屏，后台照常重读。
const catalogs = readCache<LibraryCatalog>(1)
const firstPages = readCache<api.AssetPage>()

/**
 * 资料库树要的目录：分组（带计数）、标签、标签分类和用量。
 * 挂载时先用上次读到的目录；refresh 变化时重读；读失败保留上一份，只报错。
 */
export function useCatalog(refresh: number) {
  const [catalog, setCatalog] = useState(
    () => catalogs.get('catalog') ?? null,
  )
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const stamp = readStamp()
    Promise.all([
      api.read<api.GroupPage>('/asset-groups', signal),
      api.read<api.TagPage>('/tags', signal),
      api.read<api.CategoryPage>('/tag-categories', signal),
      // 用量读不到不影响浏览，底部不显示就是了。
      api.read<Usage>('/library-usage', signal).catch(() => null),
    ])
      .then(([groups, tags, categories, usage]) => {
        if (signal.aborted) return
        const next = {
          hierarchy: groups.hierarchy_revision,
          tagHierarchy: tags.hierarchy_revision,
          groups: groups.items,
          counts: groups.asset_counts,
          tags: tags.items,
          categories: categories.items,
          usage,
        }
        catalogs.set('catalog', next, stamp)
        setError('')
        setCatalog(next)
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setError(errorMessage(e))
      })
    return () => controller.abort()
  }, [refresh])
  return { catalog, error }
}

type ListState = {
  key: string
  // 只有首屏读取成功后，才能使用这一轮刷新返回的游标。
  loadedRefresh: number
  page: api.AssetPage | null
  facets: Facets | null
  error: string
  more: 'idle' | 'loading' | 'error'
  // 翻页时资料库已经变了：已加载的部分和下一页对不上，需要从头再读。
  stale: boolean
}

/**
 * 当前条件的素材列表。首屏带计数（同一快照），滚动到底部附近再按游标取下一页。
 * 条件变化时用请求序号丢弃过期的响应；refresh 变化时原地重读，不先清空。
 * 挂载时先显示上次的首屏；loadedRefresh 仍是 -1，本轮首屏读到之前不按旧游标翻页。
 */
export function useAssetList(query: LibraryQuery, refresh: number, enabled = true) {
  const key = listPath(query, PAGE)
  const [state, setState] = useState<ListState>(() => {
    const cached = firstPages.get(key)
    return {
      key,
      loadedRefresh: -1,
      page: cached ?? null,
      facets: cached?.facets ?? null,
      error: '',
      more: 'idle',
      stale: false,
    }
  })
  const seq = useRef(0)
  const current = state.key === key ? state : null

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const mine = ++seq.current
    const stamp = readStamp()
    setState((s) =>
      s.key === key
        ? { ...s, error: '' }
        : // 计数先沿用上一次的，等新响应到了再换，避免类型分段和标签数量闪一下。
          {
            key,
            loadedRefresh: -1,
            page: null,
            facets: s.facets,
            error: '',
            more: 'idle',
            stale: false,
          },
    )
    api
      .read<api.AssetPage>(key, controller.signal)
      .then((page) => {
        if (mine !== seq.current) return
        firstPages.set(key, page, stamp)
        setState({
          key,
          loadedRefresh: refresh,
          page,
          facets: page.facets ?? null,
          error: '',
          more: 'idle',
          stale: false,
        })
      })
      .catch((e: unknown) => {
        if (mine === seq.current && !controller.signal.aborted)
          setState((s) => ({ ...s, key, error: assetListError(e) }))
      })
    return () => controller.abort()
  }, [key, refresh, enabled])

  const page = current?.page ?? null
  const busy = current?.more === 'loading'
  const ready = current?.loadedRefresh === refresh
  const loadMore = useCallback(() => {
    if (!page?.next_cursor || !ready || busy || current?.stale) return
    const mine = seq.current
    setState((s) => ({ ...s, more: 'loading' }))
    api
      .read<api.AssetPage>(listPath(query, PAGE, page.next_cursor))
      .then((next) => {
        if (mine !== seq.current) return
        setState((s) => {
          if (!s.page) return s
          if (next.library_revision !== s.page.library_revision)
            return { ...s, more: 'idle', stale: true }
          const seen = new Set(s.page.items.map((a) => a.id))
          return {
            ...s,
            more: 'idle',
            page: {
              ...s.page,
              items: [
                ...s.page.items,
                ...next.items.filter((a) => !seen.has(a.id)),
              ],
              next_cursor: next.next_cursor,
            },
          }
        })
      })
      .catch(() => {
        if (mine === seq.current) setState((s) => ({ ...s, more: 'error' }))
      })
  }, [page, ready, busy, current?.stale, query])

  return {
    page,
    facets: current?.facets ?? null,
    error: current?.error ?? '',
    loading: !page && !current?.error,
    refreshing: !ready && !current?.error,
    more: current?.more ?? 'idle',
    stale: current?.stale ?? false,
    loadMore,
  }
}

function assetListError(e: unknown): string {
  if (e instanceof ApiError && e.details && 'candidates' in e.details)
    return `${e.message}。候选为${e.details.candidates.map(({ ip, work }) => `${ip} · ${work}`).join('、')}`
  return errorMessage(e)
}
