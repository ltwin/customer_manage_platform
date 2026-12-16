import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import * as api from './api.ts'
import { ApiError } from '../../api/transport.ts'
import { getAuthSnapshot, subscribeAuth } from '../../auth/session.ts'
import { notifyCanvasInvalidate, watchCanvasEvents } from './canvasEvents.ts'
import { errorMessage } from './queue.ts'
import {
  createCanvasRefresher,
  type CanvasRefreshOptions,
  type CanvasRefreshResult,
  type CanvasRefresher,
} from './snapshotRefresh.ts'

export type { CanvasRefreshMode, CanvasRefreshOptions, CanvasRefreshResult } from './snapshotRefresh.ts'

// 重连首帧与 visibilitychange / online 补刷的协同窗口：
// 正常重连会在几十毫秒内送达首帧 invalidate 并并成单次 GET；
// 若 SSE 遭遇 429/503 或无首帧，则立刻/超时走协调器兜底补刷。
const resumeCoalesceMs = 250

// Owns snapshot ordering, event subscription and retry lifetime. A hidden
// tab drops its event stream, unless `keepAlive`: the page runs or awaits
// assistant work (a scene job held here, a live run) that its notifications
// drive.
export function useCanvasSnapshot(
  canvasID: string,
  tick: number,
  keepAlive = false,
) {
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot)
  const sessionKey =
    auth.status === 'authenticated'
      ? `${auth.account.id}:${auth.sessionEpoch}`
      : `anon:${auth.sessionEpoch}`

  const [canvas, setCanvas] = useState<api.Canvas | null>(null)
  const [syncError, setSyncError] = useState('')
  const [loading, setLoading] = useState(!!canvasID)

  const [refresher] = useState<CanvasRefresher>(() =>
    createCanvasRefresher({
      fetchCanvas: (id, signal) =>
        api.read<api.Canvas>(`/canvases/${encodeURIComponent(id)}`, signal),
      isHidden: () =>
        typeof document !== 'undefined' ? document.hidden : false,
      isOnline: () =>
        typeof navigator !== 'undefined' ? navigator.onLine : true,
      isTerminalError: (error) =>
        error instanceof ApiError && [401, 403, 404].includes(error.status),
      onSnapshot: (next) => setCanvas(next),
      onError: (err) => setSyncError(err ? errorMessage(err) : ''),
      onLoading: (next) => setLoading(next),
    }),
  )

  const refresh = useCallback(
    (options?: CanvasRefreshOptions): Promise<CanvasRefreshResult> =>
      refresher.refresh(options),
    [refresher],
  )

  const refreshCanvas =
    useRef<(options?: CanvasRefreshOptions) => Promise<CanvasRefreshResult>>(
      refresh,
    )
  refreshCanvas.current = refresh

  const keepAliveRef = useRef(keepAlive)
  const reconnect = useRef<() => void>(() => {})
  const latestTick = useRef(tick)
  latestTick.current = tick
  const mountedTick = useRef(tick)

  useEffect(() => {
    keepAliveRef.current = keepAlive
    if (document.hidden) reconnect.current()
  }, [keepAlive])

  useEffect(() => {
    mountedTick.current = latestTick.current
    refresher.setTarget(canvasID, sessionKey)

    if (!canvasID) {
      reconnect.current = () => {}
      return () => {
        refresher.clearTarget()
      }
    }

    // 初始加载走同一协调器，与后续 SSE/手动刷新共用单代次单飞语义。
    void refresher.refresh({ mode: 'explicit' })

    let stream: AbortController | undefined
    let resumeTimer: ReturnType<typeof setTimeout> | undefined
    let awaitingResumeFrame = false

    const clearResumeFallback = () => {
      awaitingResumeFrame = false
      if (resumeTimer !== undefined) {
        clearTimeout(resumeTimer)
        resumeTimer = undefined
      }
    }

    const triggerResumeFallback = () => {
      if (!awaitingResumeFrame) return
      clearResumeFallback()
      if (!document.hidden && navigator.onLine) {
        void refresher.refresh({ mode: 'background' })
      }
    }

    const connect = (expectResumeFrame = false) => {
      const wanted =
        (!document.hidden || keepAliveRef.current) &&
        navigator.onLine &&
        !!canvasID
      // Kept alive through hiding; coming back still reconnects, which re-reads.
      if (wanted && stream && document.hidden) return
      clearResumeFallback()
      stream?.abort()
      stream = undefined
      if (!wanted) return

      const currentStream = new AbortController()
      stream = currentStream
      if (expectResumeFrame && !document.hidden) {
        awaitingResumeFrame = true
        resumeTimer = setTimeout(triggerResumeFallback, resumeCoalesceMs)
      }

      void watchCanvasEvents(
        async (signal) => {
          try {
            const response = await api.connectCanvasEvents(canvasID, signal)
            if (
              !currentStream.signal.aborted &&
              awaitingResumeFrame &&
              (!response.ok ||
                !response.headers
                  .get('content-type')
                  ?.includes('text/event-stream'))
            ) {
              // 429/503 等无首帧场景立刻兜底补刷，不等重连窗口超时。
              triggerResumeFallback()
            }
            return response
          } catch (error) {
            if (!currentStream.signal.aborted && awaitingResumeFrame) {
              triggerResumeFallback()
            }
            throw error
          }
        },
        currentStream.signal,
        () => {
          clearResumeFallback()
          void refresher.invalidate()
          notifyCanvasInvalidate()
        },
        setSyncError,
      )
    }

    const handleResume = () => {
      if (document.hidden || !navigator.onLine) {
        connect(false)
        return
      }
      connect(true)
    }

    const handleOffline = () => {
      clearResumeFallback()
      connect(false)
    }

    reconnect.current = () => connect(false)
    connect(false)
    window.addEventListener('online', handleResume)
    window.addEventListener('offline', handleOffline)
    document.addEventListener('visibilitychange', handleResume)

    return () => {
      clearResumeFallback()
      stream?.abort()
      reconnect.current = () => {}
      window.removeEventListener('online', handleResume)
      window.removeEventListener('offline', handleOffline)
      document.removeEventListener('visibilitychange', handleResume)
      refresher.clearTarget()
    }
  }, [canvasID, sessionKey, refresher])

  useEffect(() => {
    if (tick === mountedTick.current) return
    mountedTick.current = tick
    if (canvasID) void refresher.refresh({ mode: 'explicit' })
  }, [tick, canvasID, refresher])

  return { canvas, syncError, loading, refreshCanvas, refresh }
}
