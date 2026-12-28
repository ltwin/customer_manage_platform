import { useEffect, useRef, useState, useMemo } from 'react'
import { usePlatforms } from './usePlatforms.ts'
import { ApiError } from '../api/transport.ts'
import { currentAccount, send } from '../creative-canvas/editor/api.ts'
import { keep, saved } from '../shootset/choices.ts'
import type { SocialPage } from '../shootstudio/social.ts'
import { handle, keyOf, type Photo, type Shape } from '../shootsearch/picker.ts'
import {
  fresh,
  unique,
  batchKey,
  pageQuery,
  rankOf,
  savePage,
  savedPages,
  gallery,
  stream,
  type Rank,
} from './session.ts'

const recentKey = (q: string) => 'q:' + q
export function useBrowser(
  scope: string,
  canvas: string,
  pages: SocialPage[],
  initial: Photo[],
  channels: { platform: string; query: string }[],
  locked: boolean,
) {
  const [extra, add] = useState<SocialPage[]>([])
  const [ready, readyNow] = useState(false)
  const [loading, busy] = useState(false)
  const [storageNote, warn] = useState('')
  const [failures, setFailures] = useState<Record<string, { message: string; code: string }>>({})
  const [mem, set] = useState(() => saved(scope + '.state', fresh()))
  const [auto, automatic] = useState(() => saved(scope + '.auto', true))
  useEffect(() => {
    keep(scope + '.auto', auto)
  }, [scope, auto])
  const [expand, expandAll] = useState(() => saved(scope + '.expand', false))
  useEffect(() => {
    keep(scope + '.expand', expand)
  }, [scope, expand])
  const [view, switchTo] = useState<'browse' | 'picks' | 'rec' | 'explore'>(
    initial.length && !mem.current ? 'explore' : 'browse',
  )
  const pending = useRef(false)
  const attempts = useRef(new Map<string, string>())
  const all = useMemo(() => [...pages, ...extra], [pages, extra])
  const configured = usePlatforms()
  const platforms = unique([...configured, ...all.map((p) => p.platform), ...channels.map((c) => c.platform)])
  const platform =
    mem.platform ??
    (mem.current
      ? 'xiaohongshu'
      : (all[0]?.platform ??
        channels[0]?.platform ??
        (configured.length === 1 ? configured[0] : 'xiaohongshu')))
  const pins = platform === 'pinterest'
  const queries = platforms.flatMap((site) =>
    unique([
      ...all.filter((p) => p.platform === site).map((p) => p.query),
      ...channels.filter((c) => c.platform === site).map((c) => c.query),
      ...(site === 'pinterest' ? (mem.pinQueries ?? []) : mem.queries),
    ]).map((query) => ({ platform: site, query })),
  )
  const current = mem.current || all.find((p) => p.platform === platform)?.query || ''
  const rank = pins
    ? 'image'
    : (mem.ranks[recentKey(current)] ??
      (all.some((p) => p.platform === platform && p.query === current && rankOf(p) === 'image')
        ? 'image'
        : 'general'))
  const batch = useMemo(
    () => all.filter((p) => p.platform === platform && p.query === current && rankOf(p) === rank),
    [all, current, rank, platform],
  )
  const last = batch.at(-1)
  const problem = failures[batchKey(current, rank, platform)]
  const hasImages = all.some((p) => p.platform === platform && p.query === current && rankOf(p) === 'image')
  const canSwitch =
    rank !== 'image' &&
    problem &&
    (hasImages ||
      ['social_unavailable', 'social_remote', 'social_page', 'social_sort', 'social_expired'].includes(
        problem.code,
      ))
  const restart = problem?.code === 'social_expired'
  const pool = useMemo(() => gallery(extra, initial), [extra, initial])
  const feed = useMemo(() => stream(batch, pool, mem.shape), [batch, pool, mem.shape])
  const groups = useMemo(() => {
    const map = new Map<string, Photo[]>()
    for (const p of pool.values()) {
      const key = p.post || p.id
      const group = map.get(key) ?? []
      group.push(p)
      map.set(key, group)
    }
    return map
  }, [pool])
  const cards = useMemo(() => {
    if (expand || rank === 'image') return feed
    const used = new Set<string>()
    return feed.filter((p) => {
      const post = p.post || p.id
      if (used.has(post)) return false
      used.add(post)
      return true
    })
  }, [feed, rank, expand])
  useEffect(() => {
    let live = true
    void savedPages(scope)
      .then((a) => {
        if (live) add(a)
      })
      .catch(() => {
        if (live) warn('本次仅在窗口内保留搜索记录')
      })
      .finally(() => {
        if (live) readyNow(true)
      })
    return () => {
      live = false
    }
  }, [scope])
  useEffect(() => {
    keep(scope + '.state', mem)
  }, [scope, mem])
  const cursorKey = JSON.stringify([view, current, rank, mem.shape, expand, ...(pins ? [platform] : [])])
  const points = all.filter((p) => p.platform === 'xiaohongshu').reduce((sum, x) => sum + (x.points ?? 10), 0)
  async function load(q: string, r: Rank, site: string, previous?: SocialPage) {
    const account = currentAccount()
    if (!account || pending.current || locked || !ready) return
    pending.current = true
    busy(true)
    const batch = batchKey(q, r, site)
    setFailures((prev) => {
      const next = { ...prev }
      delete next[batch]
      return next
    })
    const k = batch + (previous?.search_id ?? '')
    const id = attempts.current.get(k) ?? crypto.randomUUID()
    attempts.current.set(k, id)
    try {
      const page = await send<SocialPage>(
        account,
        '/v29/social/search',
        JSON.stringify({
          canvas,
          query: pageQuery(q, r, site),
          previous: previous ? handle(previous) : undefined,
        }),
        id,
      )
      attempts.current.delete(k)
      add((list) => (list.some((x) => x.search_id === page.search_id) ? list : [...list, page]))
      await savePage(scope, page).catch(() => warn('浏览器存储空间不足，本页仅在窗口内保留。'))
    } catch (e) {
      const message = e instanceof ApiError ? e.message : '无法连接搜索服务，请稍后重试'
      const code = e instanceof ApiError ? e.code : 'offline'
      setFailures((prev) => ({ ...prev, [batch]: { message, code } }))
    } finally {
      pending.current = false
      busy(false)
    }
  }
  function choose(raw: string, explicit?: Rank, site = platform) {
    const q = keyOf(raw)
    if (!q || pending.current || !ready) return
    const r =
      site === 'pinterest'
        ? 'image'
        : (explicit ??
          mem.ranks[recentKey(q)] ??
          (pages.some((p) => p.platform === site && p.query === q) ? 'image' : 'general'))
    const has = all.some((p) => p.platform === site && p.query === q && rankOf(p) === r)
    if (!has && locked) return
    switchTo('browse')
    set((prev) => ({
      ...prev,
      current: q,
      platform: site,
      ...(site === 'pinterest'
        ? { pinQueries: unique([...(prev.pinQueries ?? []), q]) }
        : {
            queries: unique([...prev.queries, q]),
            ranks: { ...prev.ranks, [recentKey(q)]: r },
          }),
    }))
    if (!has) void load(q, r, site)
  }
  const more = () => {
    if (last?.next_cursor) void load(current, rank, platform, last)
  }
  return {
    view,
    switchTo,
    ready,
    queries,
    platform,
    platforms,
    pins,
    changePlatform: (site: string) => {
      switchTo('browse')
      set((prev) => ({
        ...prev,
        platform: site,
        current: all.filter((p) => p.platform === site).at(-1)?.query ?? '',
      }))
    },
    current,
    rank,
    cards,
    groups,
    pool,
    feed,
    loading,
    problem,
    storageNote,
    switchLabel: canSwitch ? (hasImages ? '查看已有单图' : '改搜单图 · 约 ¥0.10') : '',
    retryLabel: restart ? (pins ? '重新搜索 · 1 次' : '重新搜索 · 约 ¥0.10') : last ? '重试下一页' : '重试',
    canRetry:
      problem && !['social_auth', 'social_credits', 'social_query', 'social_sort'].includes(problem.code),
    auto,
    automatic,
    expand,
    expandAll,
    choose,
    last,
    more,
    points,
    cursorKey,
    shape: mem.shape,
    changeShape: (shape: Shape) => set((prev) => ({ ...prev, shape })),
    retry: () => load(current, rank, platform, !restart && last?.next_cursor ? last : undefined),
    all,
  }
}
