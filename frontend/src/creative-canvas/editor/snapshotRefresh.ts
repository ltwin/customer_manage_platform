import type { Canvas } from './api.ts'
import { newerCanvas } from './snapshot.ts'

export type CanvasRefreshMode = 'background' | 'explicit'

export type CanvasRefreshOptions = {
  mode?: CanvasRefreshMode
  /** 期望权威快照至少覆盖到的画布修订号（canvas.revision）；缺省或 null 表示需要一次新读。 */
  minRevision?: string | null
}

export type CanvasRefreshResult =
  | { status: 'synced'; canvas: Canvas }
  | { status: 'stale'; canvas: Canvas }
  | { status: 'deferred'; reason: 'hidden' | 'offline' }
  | { status: 'aborted' }
  | { status: 'error'; error: unknown }

export type CanvasRefresherDeps = {
  fetchCanvas: (canvasID: string, signal: AbortSignal) => Promise<Canvas>
  isHidden?: () => boolean
  isOnline?: () => boolean
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (id: unknown) => void
  /** 读回修订低于 minRevision 时的有界退避补读间隔（毫秒）；长度即最大补读次数，默认 [150, 350]。 */
  catchUpDelaysMs?: readonly number[]
  /** background 刷新失败的指数退避基数（毫秒），默认 1000。 */
  errorBackoffBaseMs?: number
  /** background 刷新失败的指数退避上限（毫秒），默认 30000。 */
  errorBackoffMaxMs?: number
  /** 返回 true 的错误（默认 401/403/404）不安排 background 指数退避。 */
  isTerminalError?: (error: unknown) => boolean
  onSnapshot?: (canvas: Canvas | null) => void
  onError?: (error: unknown | null) => void
  onLoading?: (loading: boolean) => void
}

export type CanvasRefresher = {
  /** 切换账号会话或画布（含 A→B→A 切回），推进代次、清空已接受快照并中止旧等待者。 */
  setTarget(canvasID: string, sessionKey?: string): void
  /** 清空当前目标并推进代次（卸载或离开画布时调用），静默丢弃在途晚到响应。 */
  clearTarget(): void
  /** 统一刷新入口：同代次严格单飞，永不抛未捕获 rejection，必落唯一终态。 */
  refresh(options?: CanvasRefreshOptions): Promise<CanvasRefreshResult>
  /** 无水位失效入口（如 SSE invalidate），等价于 background 无水位新读。 */
  invalidate(): Promise<CanvasRefreshResult>
  /** 若当前存在因隐藏或离线延后的需求且已恢复可见在线，触发一次补偿刷新；否则返回 null。 */
  resume(): Promise<CanvasRefreshResult> | null
  hasDeferred(): boolean
  getEpoch(): number
  getAccepted(): Canvas | null
  getTarget(): { canvasID: string; sessionKey: string }
}

const revisionPattern = /^[1-9][0-9]*$/

function parseRevision(value: string | null | undefined): bigint | null {
  if (typeof value !== 'string' || !revisionPattern.test(value)) return null
  return BigInt(value)
}

/**
 * 从不同命令回执提取对应的权威画布修订水位（canvas.revision）：
 * - 批命令 / 撤销 / 图片采用：顶层 result_revision
 * - save_prompt / reuse_version_prompt：result.change.result_revision
 * 绝不误用草稿修订 draft_revision 或内容修订 result_revision_id。
 */
export function revisionFromResult(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const r = result as Record<string, unknown>
  if (typeof r.result_revision === 'string' && revisionPattern.test(r.result_revision))
    return r.result_revision
  if (r.change && typeof r.change === 'object') {
    const c = r.change as Record<string, unknown>
    if (typeof c.result_revision === 'string' && revisionPattern.test(c.result_revision))
      return c.result_revision
  }
  return null
}

function defaultIsTerminalError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('status' in error)) return false
  const status = (error as { status: unknown }).status
  return status === 401 || status === 403 || status === 404
}

type Waiter = {
  mode: CanvasRefreshMode
  minRevision: bigint | null
  /** 无水位等待者需要 >= minFlightId 的那次读取完成才能兑现。 */
  minFlightId: number
  /** 有水位等待者加入时若已有在途读，记录该在途 flightId；不达标时不计入退避次数。 */
  joinedInFlightId: number | null
  /** 已针对该等待者触发过的有界退避补读次数（上限 catchUpDelaysMs.length）。 */
  catchUpAttempts: number
  /** 若已安排下一次补读，记录目标延迟（用于汇总多个等待者的最短退避）。 */
  pendingCatchUpDelay: number | null
  resolve: (result: CanvasRefreshResult) => void
}

// 三事实权威快照协调器：
// 1. epoch（代次：账号会话 + canvasID，含 A→B→A 切回递增）
// 2. accepted（当前代次已接受的权威快照，沿用 newerCanvas 规则）
// 3. pendingDemand（待覆盖需求：waiters + needsFreshRead / deferredOnResume）
export function createCanvasRefresher(deps: CanvasRefresherDeps): CanvasRefresher {
  const isHidden = deps.isHidden ?? (() => false)
  const isOnline = deps.isOnline ?? (() => true)
  const setTimer =
    deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer =
    deps.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
  const catchUpDelaysMs = deps.catchUpDelaysMs ?? [150, 350]
  const errorBackoffBaseMs = deps.errorBackoffBaseMs ?? 1000
  const errorBackoffMaxMs = deps.errorBackoffMaxMs ?? 30000
  const isTerminalError = deps.isTerminalError ?? defaultIsTerminalError

  // 事实 1：代次与目标
  let epoch = 0
  let canvasID = ''
  let sessionKey = ''
  // 事实 2：已接受权威快照
  let accepted: Canvas | null = null
  // 事实 3：待覆盖需求
  let waiters: Waiter[] = []
  let freshReadTargetFlightId = 0
  let deferredOnResume = false

  // 同代次单飞执行态
  let readSeq = 0
  let inFlight: { flightId: number; controller: AbortController } | null = null
  let catchUpTimer: unknown = undefined
  let errorRetryTimer: unknown = undefined
  let errorRetryDelay = errorBackoffBaseMs

  function clearCatchUpTimer() {
    if (catchUpTimer !== undefined) {
      clearTimer(catchUpTimer)
      catchUpTimer = undefined
    }
  }

  function clearErrorRetryTimer() {
    if (errorRetryTimer !== undefined) {
      clearTimer(errorRetryTimer)
      errorRetryTimer = undefined
    }
  }

  function abortCurrentEpoch() {
    epoch++
    inFlight?.controller.abort()
    inFlight = null
    clearCatchUpTimer()
    clearErrorRetryTimer()
    freshReadTargetFlightId = 0
    deferredOnResume = false
    errorRetryDelay = errorBackoffBaseMs
    const staleWaiters = waiters
    waiters = []
    for (const w of staleWaiters) w.resolve({ status: 'aborted' })
  }

  function setTarget(nextCanvasID: string, nextSessionKey = '') {
    if (nextCanvasID === canvasID && nextSessionKey === sessionKey && epoch > 0)
      return
    abortCurrentEpoch()
    canvasID = nextCanvasID
    sessionKey = nextSessionKey
    accepted = null
    deps.onSnapshot?.(null)
    deps.onError?.(null)
    deps.onLoading?.(!!nextCanvasID)
  }

  function clearTarget() {
    abortCurrentEpoch()
    canvasID = ''
    sessionKey = ''
    accepted = null
    deps.onLoading?.(false)
  }

  function deferUnavailableWaiters(): boolean {
    if (!isOnline()) {
      if (waiters.length > 0 || freshReadTargetFlightId > readSeq)
        deferredOnResume = true
      const pending = waiters
      waiters = []
      freshReadTargetFlightId = 0
      clearCatchUpTimer()
      for (const w of pending)
        w.resolve({ status: 'deferred', reason: 'offline' })
      deps.onLoading?.(false)
      return true
    }
    if (isHidden()) {
      const kept: Waiter[] = []
      const deferred: Waiter[] = []
      for (const w of waiters) {
        if (w.mode === 'background') deferred.push(w)
        else kept.push(w)
      }
      if (deferred.length > 0) {
        deferredOnResume = true
        waiters = kept
        for (const w of deferred)
          w.resolve({ status: 'deferred', reason: 'hidden' })
      }
      if (waiters.length === 0) {
        freshReadTargetFlightId = 0
        clearCatchUpTimer()
        deps.onLoading?.(false)
        return true
      }
    }
    return false
  }

  function scheduleNextStep() {
    if (!canvasID || inFlight) return
    if (waiters.length === 0 && freshReadTargetFlightId <= readSeq) return
    if (deferUnavailableWaiters()) return

    const needsImmediate =
      freshReadTargetFlightId > readSeq ||
      waiters.some((w) => w.pendingCatchUpDelay === null)

    if (needsImmediate) {
      clearCatchUpTimer()
      clearErrorRetryTimer()
      startFlight()
      return
    }

    // 仅剩等待有界短退避补读的 minRevision 等待者。
    let nextDelay = Infinity
    for (const w of waiters) {
      if (w.pendingCatchUpDelay !== null && w.pendingCatchUpDelay < nextDelay)
        nextDelay = w.pendingCatchUpDelay
    }
    if (!Number.isFinite(nextDelay)) return
    clearCatchUpTimer()
    const scheduledEpoch = epoch
    catchUpTimer = setTimer(() => {
      catchUpTimer = undefined
      if (scheduledEpoch !== epoch || inFlight || !canvasID) return
      for (const w of waiters) w.pendingCatchUpDelay = null
      scheduleNextStep()
    }, nextDelay)
  }

  function startFlight() {
    if (!canvasID || inFlight) return
    const myEpoch = epoch
    const targetCanvas = canvasID
    const flightId = ++readSeq
    const controller = new AbortController()
    inFlight = { flightId, controller }
    // 已发起覆盖当前可见/在线状态的新读取，清除延后标记。
    if (!isHidden() && isOnline()) deferredOnResume = false
    const isInitialLoad = accepted === null
    if (isInitialLoad) deps.onLoading?.(true)

    void Promise.resolve()
      .then(() => deps.fetchCanvas(targetCanvas, controller.signal))
      .then(
        (fetched) => {
          if (myEpoch !== epoch) return
          inFlight = null
          accepted = newerCanvas(accepted, fetched)
          errorRetryDelay = errorBackoffBaseMs
          clearErrorRetryTimer()
          deps.onSnapshot?.(accepted)
          deps.onError?.(null)
          deps.onLoading?.(false)

          if (freshReadTargetFlightId <= flightId) freshReadTargetFlightId = 0

          const currentRev = accepted ? parseRevision(accepted.revision) : null
          const remaining: Waiter[] = []
          const toResolve: Array<{ waiter: Waiter; result: CanvasRefreshResult }> = []

          for (const w of waiters) {
            if (w.minRevision === null) {
              if (flightId >= w.minFlightId && accepted) {
                toResolve.push({
                  waiter: w,
                  result: { status: 'synced', canvas: accepted },
                })
              } else {
                // 本次读取早于该等待者到来，需补一次新读。
                w.pendingCatchUpDelay = null
                freshReadTargetFlightId = Math.max(
                  freshReadTargetFlightId,
                  flightId + 1,
                )
                remaining.push(w)
              }
              continue
            }

            // 有水位等待者
            if (accepted && currentRev !== null && currentRev >= w.minRevision) {
              toResolve.push({
                waiter: w,
                result: { status: 'synced', canvas: accepted },
              })
              continue
            }

            if (w.joinedInFlightId === flightId) {
              // 搭车的在途读早于本次写后等待开始且尚未达标：立刻转一次新读，不消耗有界补读额度。
              w.joinedInFlightId = null
              w.pendingCatchUpDelay = null
              freshReadTargetFlightId = Math.max(
                freshReadTargetFlightId,
                flightId + 1,
              )
              remaining.push(w)
              continue
            }

            // 一次开始于等待者之后的读取仍未达标：执行有界短退避补读（最多 catchUpDelaysMs.length 次）。
            if (w.catchUpAttempts < catchUpDelaysMs.length) {
              const delay = catchUpDelaysMs[w.catchUpAttempts]!
              w.catchUpAttempts++
              w.pendingCatchUpDelay = delay
              remaining.push(w)
            } else if (accepted) {
              toResolve.push({
                waiter: w,
                result: { status: 'stale', canvas: accepted },
              })
            } else {
              toResolve.push({
                waiter: w,
                result: { status: 'aborted' },
              })
            }
          }

          waiters = remaining
          for (const item of toResolve) item.waiter.resolve(item.result)
          if (myEpoch === epoch) scheduleNextStep()
        },
        (error: unknown) => {
          if (myEpoch !== epoch) return
          inFlight = null
          clearCatchUpTimer()
          freshReadTargetFlightId = 0
          deps.onError?.(error)
          deps.onLoading?.(false)

          const failedWaiters = waiters
          waiters = []
          const hasBackground = failedWaiters.some((w) => w.mode === 'background')
          for (const w of failedWaiters) w.resolve({ status: 'error', error })

          if (myEpoch !== epoch) return
          if (hasBackground && !isTerminalError(error)) {
            const delay = errorRetryDelay
            errorRetryDelay = Math.min(errorRetryDelay * 2, errorBackoffMaxMs)
            clearErrorRetryTimer()
            const scheduledEpoch = epoch
            errorRetryTimer = setTimer(() => {
              errorRetryTimer = undefined
              if (scheduledEpoch !== epoch || !canvasID) return
              void refresh({ mode: 'background' })
            }, delay)
          }
        },
      )
  }

  function refresh(options?: CanvasRefreshOptions): Promise<CanvasRefreshResult> {
    if (!canvasID) return Promise.resolve({ status: 'aborted' })

    const mode: CanvasRefreshMode = options?.mode ?? 'explicit'
    const minRev = parseRevision(options?.minRevision)

    // 同代次已接受快照已覆盖目标水位：零多余 GET，直接兑现。
    if (minRev !== null && accepted) {
      const currentRev = parseRevision(accepted.revision)
      if (currentRev !== null && currentRev >= minRev)
        return Promise.resolve({ status: 'synced', canvas: accepted })
    }

    // 离线（任意模式）或隐藏页 background 刷新：记录补偿需求并返回 deferred。
    if (!isOnline()) {
      deferredOnResume = true
      if (accepted === null) deps.onLoading?.(false)
      return Promise.resolve({ status: 'deferred', reason: 'offline' })
    }
    if (mode === 'background' && isHidden()) {
      deferredOnResume = true
      return Promise.resolve({ status: 'deferred', reason: 'hidden' })
    }

    return new Promise<CanvasRefreshResult>((resolve) => {
      const activeFlightId = inFlight?.flightId ?? null
      const minFlightId =
        minRev === null
          ? activeFlightId !== null
            ? activeFlightId + 1
            : readSeq + 1
          : 0
      if (minRev === null) {
        freshReadTargetFlightId = Math.max(freshReadTargetFlightId, minFlightId)
      }
      waiters.push({
        mode,
        minRevision: minRev,
        minFlightId,
        joinedInFlightId: minRev !== null ? activeFlightId : null,
        catchUpAttempts: 0,
        pendingCatchUpDelay: null,
        resolve,
      })
      scheduleNextStep()
    })
  }

  function invalidate(): Promise<CanvasRefreshResult> {
    return refresh({ mode: 'background', minRevision: null })
  }

  function resume(): Promise<CanvasRefreshResult> | null {
    if (!deferredOnResume || !canvasID || isHidden() || !isOnline()) return null
    deferredOnResume = false
    return refresh({ mode: 'background', minRevision: null })
  }

  return {
    setTarget,
    clearTarget,
    refresh,
    invalidate,
    resume,
    hasDeferred: () => deferredOnResume,
    getEpoch: () => epoch,
    getAccepted: () => accepted,
    getTarget: () => ({ canvasID, sessionKey }),
  }
}
