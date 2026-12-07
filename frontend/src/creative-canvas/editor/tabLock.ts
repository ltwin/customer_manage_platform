import type { Journal } from './journal.ts'

export const TAB_STORAGE_KEY = 'creative-editor-tab'
export const DEFAULT_LOCK_GRACE_MS = 600
export const DEFAULT_LOCK_POLL_MS = 50

export function tabLockName(account: string, tabID: string): string {
  return `creative-editor:${account}:${tabID}`
}

export function journalKey(account: string, tabID: string): string {
  return `${account}:${tabID}`
}

/** 只读判断持久化日志中是否存在任何未保存改动（job、非空 outbox 或非空 drafts）。 */
export function journalHasUnsavedData(journal: Journal): boolean {
  return (
    journal.job !== null ||
    (journal.outbox?.length ?? 0) > 0 ||
    Object.keys(journal.drafts ?? {}).length > 0
  )
}

export type WebLock = { name: string }

export type WebLockRequestOptions = {
  ifAvailable?: boolean
  signal?: AbortSignal
}

export type WebLockManager = {
  request<T>(
    name: string,
    options: WebLockRequestOptions,
    callback: (lock: WebLock | null) => Promise<T> | T,
  ): Promise<T>
}

export type TabLockChannel = {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown): void
  close(): void
}

export type TabStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export type PageLifecycleTarget = {
  addEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void
  removeEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void
}

export type TabLockHandle = {
  tabID: string
  lockName: string
  /** 是否因原标签页锁被占用且无未保存数据（或创作者选择独立打开）而派生了新 tabID。 */
  forked: boolean
  /** 释放 Web Lock 并在同实例 localReleasing 屏障中等待锁彻底释放完成。 */
  release(beforeRelease?: () => Promise<void> | void): Promise<void>
}

export type TabLockConflictState = {
  tabID: string
  lockName: string
  waiting: boolean
  continueWaiting: () => void
  openFreshSession: () => void
}

export type AcquireTabLockOptions = {
  account: string
  signal: AbortSignal
  locks?: WebLockManager | null
  storage?: TabStorage | null
  createChannel?: ((name: string) => TabLockChannel) | null
  lifecycle?: PageLifecycleTarget | null
  hasUnsavedData: (account: string, tabID: string) => Promise<boolean>
  onConflict?: (conflict: TabLockConflictState | null) => void
  graceMs?: number
  pollMs?: number
  generateTabID?: () => string
  /** 同 JS 实例释放屏障（默认模块级共享，覆盖 React StrictMode 成对挂载/清理）。 */
  localReleasing?: Map<string, Promise<void>>
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
}

// 模块级同实例释放屏障：跟踪从 close()/release() 到 Web Lock 彻底释放的全过程，
// 保证 React StrictMode 双挂载顺序复用同一 tabID，绝不孤立本机草稿。
const defaultLocalReleasing = new Map<string, Promise<void>>()

function isAbortError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name: unknown }).name === 'AbortError'
  )
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

function raceAbort(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const finish = () => {
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
    void promise.then(finish, finish)
  })
}

function registerReleasing(
  map: Map<string, Promise<void>>,
  lockName: string,
  done: Promise<void>,
) {
  const prev = map.get(lockName)
  const chained = (prev ? prev.catch(() => {}).then(() => done) : done)
    .catch(() => {})
    .finally(() => {
      if (map.get(lockName) === chained) map.delete(lockName)
    })
  map.set(lockName, chained)
}

async function waitForLocalRelease(
  map: Map<string, Promise<void>>,
  lockName: string,
  signal: AbortSignal,
): Promise<boolean> {
  while (true) {
    if (signal.aborted) return false
    const pending = map.get(lockName)
    if (!pending) return true
    await raceAbort(pending, signal)
  }
}

function attachResponder(
  lockName: string,
  createChannel: ((name: string) => TabLockChannel) | null,
  lifecycle: PageLifecycleTarget | null,
): () => void {
  let active = true
  let channel: TabLockChannel | null = null
  if (createChannel) {
    try {
      channel = createChannel(lockName)
      channel.onmessage = (event) => {
        if (!active || !channel) return
        const data = event.data as { type?: unknown; nonce?: unknown } | null
        if (data && data.type === 'ping' && typeof data.nonce === 'string') {
          try {
            channel.postMessage({ type: 'pong', nonce: data.nonce })
          } catch {
            // 通道已关闭时忽略
          }
        }
      }
    } catch {
      channel = null
    }
  }
  const detach = () => {
    if (!active) return
    active = false
    if (channel) {
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // 忽略重复关闭
      }
      channel = null
    }
    lifecycle?.removeEventListener('pagehide', detach)
    lifecycle?.removeEventListener('beforeunload', detach)
  }
  // 跨文档卸载（含 F5 刷新）时立刻摘除应答器，避免旧页卸载瞬间误回 pong。
  lifecycle?.addEventListener('pagehide', detach)
  lifecycle?.addEventListener('beforeunload', detach)
  return detach
}

function requestLockHeld(params: {
  locks: WebLockManager
  lockName: string
  tabID: string
  forked: boolean
  mode: { ifAvailable: true } | { signal: AbortSignal }
  outerSignal: AbortSignal
  localReleasing: Map<string, Promise<void>>
  createChannel: ((name: string) => TabLockChannel) | null
  lifecycle: PageLifecycleTarget | null
  isCancelled?: () => boolean
}): Promise<TabLockHandle | null> {
  const {
    locks,
    lockName,
    tabID,
    forked,
    mode,
    outerSignal,
    localReleasing,
    createChannel,
    lifecycle,
    isCancelled,
  } = params
  const cancelled = () =>
    outerSignal.aborted ||
    ('signal' in mode && mode.signal.aborted) ||
    !!isCancelled?.()

  if (cancelled()) return Promise.resolve(null)

  return new Promise<TabLockHandle | null>((resolve, reject) => {
    let settledReady = false
    let handleCreated = false
    let releaseGate!: () => void
    const heldUntil = new Promise<void>((r) => {
      releaseGate = r
    })
    let requestDoneResolve!: () => void
    const requestDone = new Promise<void>((r) => {
      requestDoneResolve = r
    })

    // 若锁回调尚未拿到句柄外部即中止（例如 React StrictMode 立即清理），
    // 同步登记 requestDone 到 localReleasing，保证紧随其后的二次挂载等待原锁彻底释放。
    const onEarlyAbort = () => {
      if (!handleCreated) {
        registerReleasing(localReleasing, lockName, requestDone)
      }
    }
    outerSignal.addEventListener('abort', onEarlyAbort, { once: true })

    const requestPromise = locks.request(lockName, mode, async (lock) => {
      if (!lock || cancelled()) {
        if (!settledReady) {
          settledReady = true
          resolve(null)
        }
        return
      }

      const detachResponder = attachResponder(lockName, createChannel, lifecycle)
      let releaseChain: Promise<void> | null = null
      const handle: TabLockHandle = {
        tabID,
        lockName,
        forked,
        release(beforeRelease?: () => Promise<void> | void): Promise<void> {
          if (releaseChain) return releaseChain
          detachResponder()
          const done = (async () => {
            try {
              await beforeRelease?.()
            } finally {
              releaseGate()
              await requestDone
            }
          })()
          releaseChain = done
          registerReleasing(localReleasing, lockName, done)
          return done
        },
      }
      handleCreated = true
      outerSignal.removeEventListener('abort', onEarlyAbort)
      if (!settledReady) {
        settledReady = true
        resolve(handle)
      }
      await heldUntil
    })

    void requestPromise.then(
      () => {
        outerSignal.removeEventListener('abort', onEarlyAbort)
        requestDoneResolve()
        if (!settledReady) {
          settledReady = true
          resolve(null)
        }
      },
      (err: unknown) => {
        outerSignal.removeEventListener('abort', onEarlyAbort)
        requestDoneResolve()
        if (!settledReady) {
          settledReady = true
          if (cancelled() || isAbortError(err)) resolve(null)
          else reject(err)
        }
      },
    )
  })
}

function defaultBrowserLocks(): WebLockManager | null {
  if (typeof navigator === 'undefined' || !navigator.locks) return null
  return navigator.locks as unknown as WebLockManager
}

function defaultBrowserStorage(): TabStorage | null {
  if (typeof sessionStorage === 'undefined') return null
  return sessionStorage
}

function defaultBrowserChannel(): ((name: string) => TabLockChannel) | null {
  if (typeof BroadcastChannel === 'undefined') return null
  return (name) => {
    const channel = new BroadcastChannel(name)
    let currentHandler: ((event: { data: unknown }) => void) | null = null
    return {
      get onmessage() {
        return currentHandler
      },
      set onmessage(handler: ((event: { data: unknown }) => void) | null) {
        currentHandler = handler
        channel.onmessage = handler
          ? (event: MessageEvent) => handler({ data: event.data })
          : null
      },
      postMessage: (message: unknown) => channel.postMessage(message),
      close: () => channel.close(),
    }
  }
}

function defaultBrowserLifecycle(): PageLifecycleTarget | null {
  if (typeof window === 'undefined') return null
  return window
}

/**
 * 获取当前标签页的草稿 Web Lock：
 * 1. Web Lock 保持唯一写入所有权（缺 Web Locks 时抛出明确降级提示）；
 * 2. 同 JS 实例通过 localReleasing 成对屏障覆盖 React StrictMode 双挂载；
 * 3. 遇占锁时在短宽限窗（默认 600ms，支持无 BroadcastChannel 退化纯轮询）探测；
 * 4. 宽限窗后仍占锁（或收到活跃页 pong）时只读检查原键是否有未保存数据：
 *    - 无未保存数据 → 静默派生新 tabID 写回 sessionStorage 秒开；
 *    - 确有未保存数据 → 保留原 sessionStorage 并暴露非卡死冲突态（支持继续等待自动接管或独立打开）。
 */
export async function acquireTabLock(
  options: AcquireTabLockOptions,
): Promise<TabLockHandle | null> {
  const { account, signal } = options
  const locks =
    options.locks !== undefined ? options.locks : defaultBrowserLocks()
  if (!locks) {
    throw new Error('当前浏览器不支持安全的多窗口草稿，请使用新版浏览器')
  }

  const storage =
    options.storage !== undefined ? options.storage : defaultBrowserStorage()
  const createChannel =
    options.createChannel !== undefined
      ? options.createChannel
      : defaultBrowserChannel()
  const lifecycle =
    options.lifecycle !== undefined
      ? options.lifecycle
      : defaultBrowserLifecycle()
  const localReleasing = options.localReleasing ?? defaultLocalReleasing
  const graceMs = options.graceMs ?? DEFAULT_LOCK_GRACE_MS
  const pollMs = options.pollMs ?? DEFAULT_LOCK_POLL_MS
  const generateTabID = options.generateTabID ?? (() => crypto.randomUUID())
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? (() => Date.now())

  if (signal.aborted) return null

  const existingTab = storage?.getItem(TAB_STORAGE_KEY)
  const tab = existingTab || generateTabID()
  if (!existingTab) storage?.setItem(TAB_STORAGE_KEY, tab)
  const lockName = tabLockName(account, tab)

  if (!(await waitForLocalRelease(localReleasing, lockName, signal))) return null

  const immediate = await requestLockHeld({
    locks,
    lockName,
    tabID: tab,
    forked: false,
    mode: { ifAvailable: true },
    outerSignal: signal,
    localReleasing,
    createChannel,
    lifecycle,
  })
  if (immediate || signal.aborted) return immediate

  // 短宽限窗：兼容 F5 刷新卸载窗口；若有 BroadcastChannel 且收到活跃旧页 pong 则提前结束探测。
  let peerAlive = false
  let probeChannel: TabLockChannel | null = null
  const nonce = generateTabID()
  let wakeOnPong: (() => void) | null = null
  if (createChannel) {
    try {
      probeChannel = createChannel(lockName)
      probeChannel.onmessage = (event) => {
        const data = event.data as { type?: unknown; nonce?: unknown } | null
        if (data && data.type === 'pong' && data.nonce === nonce) {
          peerAlive = true
          wakeOnPong?.()
        }
      }
      probeChannel.postMessage({ type: 'ping', nonce })
    } catch {
      probeChannel = null
    }
  }

  const deadline = now() + graceMs
  try {
    while (!signal.aborted && !peerAlive) {
      const remaining = deadline - now()
      if (remaining <= 0) break
      const waitMs = Math.min(pollMs, remaining)
      await new Promise<void>((resolve) => {
        let finished = false
        const done = () => {
          if (finished) return
          finished = true
          wakeOnPong = null
          signal.removeEventListener('abort', done)
          resolve()
        }
        wakeOnPong = done
        signal.addEventListener('abort', done, { once: true })
        void sleep(waitMs, signal).then(done, done)
      })
      if (signal.aborted || peerAlive) break
      if (!(await waitForLocalRelease(localReleasing, lockName, signal)))
        return null
      const acquired = await requestLockHeld({
        locks,
        lockName,
        tabID: tab,
        forked: false,
        mode: { ifAvailable: true },
        outerSignal: signal,
        localReleasing,
        createChannel,
        lifecycle,
      })
      if (acquired) return acquired
    }
  } finally {
    wakeOnPong = null
    if (probeChannel) {
      probeChannel.onmessage = null
      try {
        probeChannel.close()
      } catch {
        // 忽略关闭异常
      }
    }
  }

  if (signal.aborted) return null

  const unsaved = await options.hasUnsavedData(account, tab)
  if (signal.aborted) return null

  // 只读检查期间若旧锁刚好释放，直接接管原会话，不闪烁冲突提示也不必分叉。
  const justFreed = await requestLockHeld({
    locks,
    lockName,
    tabID: tab,
    forked: false,
    mode: { ifAvailable: true },
    outerSignal: signal,
    localReleasing,
    createChannel,
    lifecycle,
  })
  if (justFreed || signal.aborted) return justFreed

  const acquireFresh = async (): Promise<TabLockHandle | null> => {
    if (signal.aborted) return null
    const freshTab = generateTabID()
    storage?.setItem(TAB_STORAGE_KEY, freshTab)
    const freshLockName = tabLockName(account, freshTab)
    return requestLockHeld({
      locks,
      lockName: freshLockName,
      tabID: freshTab,
      forked: true,
      mode: { signal },
      outerSignal: signal,
      localReleasing,
      createChannel,
      lifecycle,
    })
  }

  if (!unsaved) {
    return acquireFresh()
  }

  // 原键确有未保存数据：保持 sessionStorage 原值，向界面提供非卡死选择，
  // 同时持续等待原锁释放，一旦释放即自动无缝接管原草稿。
  let choseFresh = false
  let waiting = false
  const waitController = new AbortController()
  const onOuterAbort = () => waitController.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })

  let resolveFreshChoice!: () => void
  const freshChosen = new Promise<void>((resolve) => {
    resolveFreshChoice = resolve
  })

  const publishConflict = () => {
    if (signal.aborted || choseFresh) return
    options.onConflict?.({
      tabID: tab,
      lockName,
      waiting,
      continueWaiting,
      openFreshSession,
    })
  }

  const continueWaiting = () => {
    if (signal.aborted || choseFresh) return
    waiting = true
    publishConflict()
  }

  const openFreshSession = () => {
    if (signal.aborted || choseFresh) return
    choseFresh = true
    options.onConflict?.(null)
    waitController.abort()
    resolveFreshChoice()
  }

  publishConflict()

  const originalWait = requestLockHeld({
    locks,
    lockName,
    tabID: tab,
    forked: false,
    mode: { signal: waitController.signal },
    outerSignal: signal,
    localReleasing,
    createChannel,
    lifecycle,
    isCancelled: () => choseFresh,
  })
  // 若 fresh 分支抢先胜出但 originalWait 恰好同拍拿到锁，确保立刻释放原锁不泄漏。
  void originalWait.then(
    (h) => {
      if (h && (choseFresh || signal.aborted)) void h.release()
    },
    () => {},
  )

  const winner = await Promise.race([
    originalWait.then((handle) => ({ kind: 'original' as const, handle })),
    freshChosen.then(() => ({ kind: 'fresh' as const, handle: null })),
  ])

  signal.removeEventListener('abort', onOuterAbort)
  options.onConflict?.(null)

  if (signal.aborted) {
    waitController.abort()
    if (winner.handle) void winner.handle.release()
    return null
  }
  if (choseFresh) {
    if (winner.handle) void winner.handle.release()
    return acquireFresh()
  }
  if (winner.kind === 'original' && winner.handle) {
    return winner.handle
  }
  return null
}
