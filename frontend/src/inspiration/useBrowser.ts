import { cluster, metadata, sample } from './similar.ts'
import { batchStudio, inspirationKey, socialApi } from '../shootbinding/version.ts'
import { useEffect, useRef, useState, useMemo } from 'react'
import { useSources } from './usePlatforms.ts'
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
  const { configured, paging } = useSources()
  const platforms = unique([...configured, ...all.map((p) => p.platform), ...channels.map((c) => c.platform)])
  const platform =
    mem.platform ??
    (mem.current
      ? 'xiaohongshu'
      : (all[0]?.platform ??
        channels[0]?.platform ??
        (configured.length === 1 ? configured[0] : 'xiaohongshu')))
  const pins = platform === 'pinterest'
  const isBatch = pins && paging[platform] === 'batch'
  const available = configured.includes(platform)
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
  const [bill, billed] = useState<Record<string, number>>({})
  const info = last?.batch
  const amount = info?.settled ?? bill[info?.id ?? '']
  useEffect(() => {
    const account = currentAccount()
    if (!last || !info || !account || amount || !isBatch) return
    const controller = new AbortController()
    const handles = [1000, 11000, 26000, 57000].map((ms) =>
      setTimeout(() => {
        void send<{ settled: number }>(
          account,
          socialApi + 'bill',
          JSON.stringify({ canvas, previous: handle(last) }),
          crypto.randomUUID(),
          controller.signal,
        )
          .then((v) => {
            if (v.settled && !controller.signal.aborted) billed((prev) => ({ ...prev, [info.id]: v.settled }))
          })
          .catch(() => {})
      }, ms),
    )
    return () => {
      controller.abort()
      handles.forEach(clearTimeout)
    }
  }, [canvas, last, info, amount, isBatch])
  const activePages = useMemo(
    () => (info ? batch.filter((page) => page.batch?.id === info.id) : batch),
    [batch, info],
  )
  type Pending = { query: string; id: string; limit: number; time: number }
  const jobKey = scope + '.waiting'
  const [job, setJob] = useState<Pending | undefined>(() => {
    const value = saved<Pending | undefined>(jobKey, undefined)
    return value && Date.now() - value.time < 8 * 3600 * 1000 ? value : undefined
  })
  const [stopping, stop] = useState(false)
  async function cancelJob() {
    const account = currentAccount()
    if (!account || !job || stopping || locked) return
    stop(true)
    try {
      await send(account, socialApi + 'stop', JSON.stringify({ canvas }), job.id)
    } catch {
      warn('暂未确认停止，正在核对原任务。')
      stop(false)
    }
  }
  const [expanded, expanding] = useState(false)
  const online = available && (!info || isBatch)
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
  const variants = useMemo(() => {
    const m = new Map<string, Photo[]>()
    for (const page of all)
      for (const image of gallery([page], []).values()) {
        const list = m.get(image.id) ?? []
        const original = pool.get(image.id)
        list.push(original?.page.search_id === page.search_id ? original : image)
        m.set(image.id, list)
      }
    return m
  }, [all, pool])
  const activePool = useMemo(() => {
    if (!info) return pool
    const map = new Map(pool)
    for (const [key, options] of variants) {
      const exact = options.find((p) => p.page.batch?.id === info.id)
      if (exact) map.set(key, exact)
    }
    return map
  }, [pool, info, variants])
  const hideAI = !!mem.hideAI
  const feed = useMemo(
    () =>
      stream(activePages, activePool, mem.shape).filter((p) => !pins || !hideAI || metadata(p)?.ai !== true),
    [activePages, activePool, mem.shape, hideAI, pins],
  )
  const [known, remember] = useState(() => new Map<string, Float32Array>())
  function loaded(id: string, img: HTMLImageElement) {
    if (known.has(id)) return
    const vector = sample(img)
    if (!vector) return
    remember((prev) => new Map(prev).set(id, vector))
  }
  const similar = useMemo(() => cluster(info ? feed : [], known), [feed, info, known])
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
    if (info && !mem.showSimilar) return similar.covers
    if (expand || rank === 'image') return feed
    const used = new Set<string>()
    return feed.filter((p) => {
      const post = p.post || p.id
      if (used.has(post)) return false
      used.add(post)
      return true
    })
  }, [feed, rank, expand, info, similar, mem.showSimilar])
  useEffect(() => {
    let live = true
    const manual = [inspirationKey, currentAccount(), canvas, 'manual'].join('.')
    void Promise.all([
      savedPages(scope),
      batchStudio && manual !== scope && !locked ? savedPages(manual) : Promise.resolve([]),
    ])
      .then(([local, shared]) => {
        const a = [
          ...shared.filter((x) => x.batch && !local.some((y) => y.search_id === x.search_id)),
          ...local,
        ]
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
  }, [scope, canvas, locked])
  useEffect(() => {
    keep(scope + '.state', mem)
  }, [scope, mem])
  const cursorKey = JSON.stringify([
    view,
    current,
    rank,
    mem.shape,
    expand,
    ...(info ? [info.id] : []),
    ...(pins ? [platform] : []),
  ])
  const points = all.filter((p) => p.platform === 'xiaohongshu').reduce((sum, x) => sum + (x.points ?? 10), 0)
  async function load(q: string, r: Rank, site: string, previous?: SocialPage, expand = 0) {
    const account = currentAccount()
    if (!account || pending.current || locked || !ready || !configured.includes(site)) return
    pending.current = true
    busy(true)
    const batch = batchKey(q, r, site)
    setFailures((prev) => {
      const next = { ...prev }
      delete next[batch]
      return next
    })
    const k = batch + (previous?.search_id ?? '') + ':' + expand
    const durable = paging[site] === 'batch' && !previous
    const storage = [inspirationKey, account, canvas, 'operation', k].join('.')
    const old = durable ? saved(storage, { id: '', time: 0 }) : undefined
    const id =
      old?.id && Date.now() - old.time < 8 * 3600 * 1000
        ? old.id
        : (attempts.current.get(k) ?? crypto.randomUUID())
    if (durable && !keep(storage, { id, time: old?.id === id ? old.time : Date.now() })) {
      pending.current = false
      busy(false)
      warn('无法保存采集凭据。请允许浏览器存储后重试。')
      return
    }
    if (durable) {
      const record = { query: q, id, limit: expand || 40, time: old?.id === id ? old.time : Date.now() }
      keep(jobKey, record)
      setJob(record)
      stop(false)
    }
    function done() {
      if (durable && saved<Pending | undefined>(jobKey, undefined)?.id === id) {
        keep(jobKey, null)
        setJob(undefined)
        stop(false)
      }
    }
    expanding(expand > 0)
    attempts.current.set(k, id)
    try {
      const page = await send<SocialPage>(
        account,
        socialApi + 'search',
        JSON.stringify({
          canvas,
          query: pageQuery(q, r, site),
          expand: expand || undefined,
          previous: previous ? handle(previous) : undefined,
        }),
        id,
      )
      attempts.current.delete(k)
      done()
      add((list) => (list.some((x) => x.search_id === page.search_id) ? list : [...list, page]))
      await savePage(scope, page).catch(() => warn('浏览器存储空间不足，本页仅在窗口内保留。'))
    } catch (e) {
      const message = e instanceof ApiError ? e.message : '无法连接搜索服务，请稍后重试'
      const code = e instanceof ApiError ? e.code : 'offline'
      if (!['offline', 'social_wait'].includes(code)) done()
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
    if (!has && (locked || !configured.includes(site))) return
    switchTo('browse')
    set((prev) => ({
      ...prev,
      current: q,
      sites: {
        ...prev.sites,
        [prev.platform ?? platform]: { current: prev.current || current, shape: prev.shape },
      },
      shape: site === platform ? prev.shape : (prev.sites?.[site]?.shape ?? 'any'),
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
    isBatch,
    job: job?.query === current && isBatch && !locked ? job : undefined,
    stopping,
    cancelJob,
    resume: () => {
      if (job) void load(job.query, 'image', 'pinterest', undefined, job.limit === 80 ? 80 : 0)
    },
    online,
    available,
    info,
    configured,
    amount,
    variants,
    activePool,
    similar,
    loaded,
    hideAI,
    hide: (v: boolean) => set((prev) => ({ ...prev, hideAI: v })),
    showSimilar: !!mem.showSimilar,
    reveal: () => set((prev) => ({ ...prev, showSimilar: !prev.showSimilar })),
    expandBatch: () => load(current, rank, platform, undefined, 80),
    changePlatform: (site: string) => {
      switchTo('browse')
      set((prev) => ({
        ...prev,
        platform: site,
        sites: { ...prev.sites, [platform]: { current, shape: prev.shape } },
        shape: prev.sites?.[site]?.shape ?? 'any',
        current: prev.sites?.[site]?.current ?? all.filter((p) => p.platform === site).at(-1)?.query ?? '',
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
    retryLabel: isBatch
      ? '查看原任务'
      : restart
        ? pins
          ? '重新搜索 · 1 次'
          : '重新搜索 · 约 ¥0.10'
        : last
          ? '重试下一页'
          : '重试',
    canRetry:
      online &&
      problem &&
      !(
        isBatch &&
        (restart || ['social_unconfirmed', 'social_stopped', 'social_refused'].includes(problem.code))
      ) &&
      !['social_auth', 'social_credits', 'social_query', 'social_sort'].includes(problem.code),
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
    retry: () =>
      load(current, rank, platform, !restart && last?.next_cursor ? last : undefined, expanded ? 80 : 0),
    all,
  }
}
