import { useEffect, useState } from 'react'
import { journalStorage } from './journal.ts'
import { SaveQueue, errorMessage } from './queue.ts'
import {
  acquireTabLock,
  journalHasUnsavedData,
  journalKey,
  type TabLockHandle,
} from './tabLock.ts'
import * as api from './api.ts'

export type JournalLockConflict = {
  tabID: string
  waiting: boolean
  message: string
  continueWaiting: () => void
  openFreshSession: () => void
}

export function useJournal(account: string): {
  queue: SaveQueue | null
  error: string
  lockConflict: JournalLockConflict | null
} {
  const [queue, setQueue] = useState<SaveQueue | null>(null)
  const [, redraw] = useState(0)
  const [error, setError] = useState('')
  const [lockConflict, setLockConflict] = useState<JournalLockConflict | null>(
    null,
  )

  useEffect(() => {
    let live = true
    const controller = new AbortController()
    let activeQueue: SaveQueue | undefined
    let lockHandle: TabLockHandle | undefined

    setQueue(null)
    setError('')
    setLockConflict(null)

    const initialize = async () => {
      const handle = await acquireTabLock({
        account,
        signal: controller.signal,
        hasUnsavedData: async (acc, tabID) => {
          const probe = journalStorage(journalKey(acc, tabID))
          try {
            const journal = await probe.load()
            return journalHasUnsavedData(journal)
          } catch {
            // 无法只读确认原键为空时按存在未保存数据保守处理，绝不静默丢弃原草稿入口。
            return true
          } finally {
            probe.close?.()
          }
        },
        onConflict: (conflict) => {
          if (!live) return
          if (!conflict) {
            setLockConflict(null)
            return
          }
          setError('')
          setLockConflict({
            tabID: conflict.tabID,
            waiting: conflict.waiting,
            message: conflict.waiting
              ? '正在等待原标签页释放未保存改动；原页关闭或刷新完成后会自动无缝接管，也可改以独立新标签页打开'
              : '原标签页或刷新中的旧页存在未保存改动；可继续等待接管原草稿，或以独立新标签页打开（原草稿会完好保留在原会话中）',
            continueWaiting: conflict.continueWaiting,
            openFreshSession: conflict.openFreshSession,
          })
        },
      })
      if (!handle || !live) {
        if (handle) void handle.release()
        return
      }
      lockHandle = handle
      setError('')
      setLockConflict(null)
      const q = new SaveQueue(
        journalStorage(journalKey(account, handle.tabID)),
        {
          send: (job) => api.send(account, job.path, job.body, job.operation),
          lookup: (operation) => {
            if (api.currentAccount() !== account)
              return Promise.reject(new Error('请重新登录原账号恢复保存'))
            return api
              .read<api.Receipt>(`/operations/${operation}`)
              .then((receipt) => receipt.response)
          },
        },
        () => {
          if (live) redraw((n) => n + 1)
        },
      )
      activeQueue = q
      await q.load()
      if (!live) {
        await handle.release(() => q.close())
        return
      }
      setQueue(q)
    }

    const flushOnHide = () => {
      if (document.hidden) void activeQueue?.flushPendingWrites().catch(() => {})
    }
    const flushOnPageHide = () => {
      void activeQueue?.flushPendingWrites().catch(() => {})
    }
    document.addEventListener('visibilitychange', flushOnHide)
    window.addEventListener('pagehide', flushOnPageHide)

    void initialize().catch((e: unknown) => {
      if (live && !controller.signal.aborted) {
        setLockConflict(null)
        setError(errorMessage(e))
      }
    })

    return () => {
      live = false
      controller.abort()
      document.removeEventListener('visibilitychange', flushOnHide)
      window.removeEventListener('pagehide', flushOnPageHide)
      if (lockHandle) {
        const h = lockHandle
        const q = activeQueue
        lockHandle = undefined
        void h.release(() => q?.close())
      } else if (activeQueue) {
        void activeQueue.close()
      }
    }
  }, [account])

  return { queue, error, lockConflict }
}
