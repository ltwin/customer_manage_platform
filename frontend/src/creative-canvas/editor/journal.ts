import type { components } from '../../api/schema'
import { intentKinds, intentStates, type Intent } from './outbox.ts'
// The journal owns local recovery only. It never marks server data as saved.
export type Job = {
  path: string
  body: string
  operation: string
  state: 'ready' | 'unknown' | 'rejected'
  message: string
  draftKey?: string
  draftValue?: Draft
  // The outbox intent this immutable request carries, if any.
  intent?: string
  // Rejected because another window saved first (creative_revision_conflict).
  conflict?: boolean
  // 被拒时服务端给出的错误码；早于此字段写下的草稿没有它。
  code?: string
}
export type Draft = {
  prompt?: components['schemas']['CreativeSavePromptPayload']
  value: string
  title: string
  kind: 'text' | 'link' | 'image' | 'video' | 'audio'
  dataRevision?: string
  contentRevision?: string | null
}
export type Journal = {
  version: 1
  job: Job | null
  drafts: Record<string, Draft>
  // Ordered canvas edits not yet visible in a server snapshot.
  outbox?: Intent[]
}
export const emptyJournal = (): Journal => ({
  version: 1,
  job: null,
  drafts: {},
})

export interface JournalStorage {
  load(): Promise<Journal>
  save(value: Journal): Promise<void>
  close?(): void
}
export function journalStorage(key: string): JournalStorage {
  let dbPromise: Promise<IDBDatabase> | null = null
  let closed = false

  function database(): Promise<IDBDatabase> {
    if (closed) {
      return Promise.reject(new Error('本机草稿存储已关闭'))
    }
    if (dbPromise) return dbPromise
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('creative-canvas-journal', 1)
      open.onupgradeneeded = () => {
        open.result.createObjectStore('journals')
      }
      open.onsuccess = () => {
        const db = open.result
        if (closed) {
          db.close()
          reject(new Error('本机草稿存储已关闭'))
          return
        }
        db.onversionchange = () => {
          db.close()
          if (dbPromise === pending) dbPromise = null
        }
        db.onclose = () => {
          if (dbPromise === pending) dbPromise = null
        }
        resolve(db)
      }
      open.onerror = () => {
        if (dbPromise === pending) dbPromise = null
        reject(new Error('无法打开本机草稿存储，请保留输入后重试'))
      }
      open.onblocked = () => {
        if (dbPromise === pending) dbPromise = null
        reject(new Error('草稿存储被其他窗口占用，请关闭旧窗口后重试'))
      }
    })
    dbPromise = pending
    return pending
  }

  return {
    async load() {
      const db = await database()
      return new Promise<Journal>((resolve, reject) => {
        const tx = db.transaction('journals', 'readonly')
        const req = tx.objectStore('journals').get(key)
        tx.oncomplete = () => {
          const value = req.result as Journal | undefined
          if (
            value &&
            (value.version !== 1 ||
              !value.drafts ||
              typeof value.drafts !== 'object' ||
              !('job' in value) ||
              Object.values(value.drafts).some(
                (d) =>
                  !d ||
                  typeof d.value !== 'string' ||
                  typeof d.title !== 'string' ||
                  !['text', 'link', 'image', 'video', 'audio'].includes(d.kind),
              ) ||
              (value.outbox &&
                (!Array.isArray(value.outbox) ||
                  value.outbox.some(
                    (i) =>
                      !i ||
                      typeof i.id !== 'string' ||
                      typeof i.canvasID !== 'string' ||
                      !intentKinds.includes(i.kind) ||
                      !intentStates.includes(i.state) ||
                      (i.actions !== undefined && !Array.isArray(i.actions)),
                  ))) ||
              (value.job &&
                (typeof value.job.body !== 'string' ||
                  typeof value.job.operation !== 'string' ||
                  typeof value.job.path !== 'string' ||
                  (value.job.code !== undefined &&
                    typeof value.job.code !== 'string') ||
                  !['ready', 'unknown', 'rejected'].includes(value.job.state))))
          ) {
            reject(new Error('本机草稿格式无法识别；请保留此浏览器数据'))
            return
          }
          resolve(value ?? emptyJournal())
        }
        tx.onabort = () => {
          reject(new Error('本机草稿读取失败'))
        }
      })
    },
    async save(value) {
      const db = await database()
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('journals', 'readwrite')
        tx.objectStore('journals').put(value, key)
        tx.oncomplete = () => {
          resolve()
        }
        tx.onabort = () => {
          reject(new Error('本机草稿保存失败；请保留输入并确认原操作结果'))
        }
      })
    },
    close() {
      closed = true
      const current = dbPromise
      dbPromise = null
      if (current) {
        void current.then(
          (db) => {
            try {
              db.close()
            } catch {
              // 忽略已关闭连接
            }
          },
          () => {},
        )
      }
    },
  }
}
