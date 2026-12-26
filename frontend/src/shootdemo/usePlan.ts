import { useCallback, useEffect, useRef, useState } from 'react'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { readPlan, writePlan, type Doc, type Plan } from './data.ts'
import { mergePlan, applyPreviews, type PreviewPatch } from './editions.ts'

// A retry must reuse the exact operation, including its original expected
// revision. Later local edits stay separate until that operation is settled.
const pendingWrite = (base: Doc, local: Plan, send = local) => ({
  base,
  local,
  send,
  key: { op: crypto.randomUUID(), time: new Date().toISOString() },
  acknowledged: false,
})

export function usePlan(id: string) {
  const saved = useRef<Doc | undefined>(undefined)
  const latest = useRef<Plan | undefined>(undefined)
  const pending = useRef<ReturnType<typeof pendingWrite> | undefined>(undefined)
  const flight = useRef<Promise<boolean> | null>(null)
  const [view, show] = useState<Doc>()
  const [error, fail] = useState('')
  const [sync, status] = useState('')
  const [changed, tick] = useState(0)
  const timer = useRef(0)
  const refresh = useCallback(async () => {
    try {
      const d = await readPlan(id)
      if (flight.current || latest.current !== saved.current?.plan) return
      if (!saved.current || Number(d.revision) > Number(saved.current.revision)) {
        status(saved.current ? '已同步最新修改' : '已保存')
        saved.current = d
        latest.current = d.plan
        show(d)
      }
      tick((x) => x + 1)
    } catch (e) {
      fail((e as Error).message)
    }
  }, [id])

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    if (!flight.current) {
      flight.current = (async () => {
        while (latest.current && saved.current && saved.current.plan !== latest.current) {
          if (!pending.current && latest.current.shots.some((s) => !s.name.trim()))
            throw Error('请填写镜头名再保存')
          status('正在保存…')
          let attempt = (pending.current ??= pendingWrite(saved.current, latest.current))
          if (!attempt.acknowledged) {
            try {
              await writePlan(attempt.base, attempt.send, attempt.key)
            } catch (err) {
              const code = err instanceof Error && 'status' in err ? Number(err.status) : 0
              // A validation rejection is definite. Transport failures and
              // lost responses need a replay before sending a different body.
              if (code >= 400 && code < 500 && code !== 408) pending.current = undefined
              if (code !== 409) throw err
              const remote = await readPlan(id)
              const sent = mergePlan(attempt.base.plan, attempt.send, remote.plan)
              if (sent !== remote.plan) {
                attempt = pending.current = pendingWrite(remote, attempt.local, sent)
                try {
                  await writePlan(remote, sent, attempt.key)
                } catch (second) {
                  if (second instanceof Error && 'status' in second && second.status === 409)
                    pending.current = undefined
                  throw second
                }
              } else pending.current = attempt
            }
            attempt.acknowledged = true
          }
          const d = await readPlan(id)
          const next: Plan =
            latest.current === attempt.local ? d.plan : mergePlan(attempt.local, latest.current!, d.plan)
          pending.current = undefined
          saved.current = d
          latest.current = next
          show({ ...d, plan: next })
        }
        status('已保存')
        fail('')
        return true
      })()
        .catch((e) => {
          fail(e.message || '保存失败，已保留本页改动')
          status('未保存')
          return false
        })
        .finally(() => {
          flight.current = null
        })
    }
    return flight.current
  }, [id])
  function publish(next: Plan) {
    latest.current = next
    show({ ...saved.current!, plan: next })
    status('编辑中')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 520)
  }
  function edit(next: Plan) {
    if (!view || !latest.current) return
    try {
      publish(mergePlan(view.plan, next, latest.current))
    } catch (err) {
      fail((err as Error).message)
    }
  }
  async function savePreviews(updates: PreviewPatch[]) {
    if (!updates.length) return true
    if (!latest.current || !saved.current || saved.current.id !== id) throw Error('已切换策划，请重新打开')
    if (!(await flush())) return false
    await refresh()
    publish(applyPreviews(latest.current, updates))
    return flush()
  }
  async function reload() {
    if (flight.current) await flight.current
    if (latest.current !== saved.current?.plan && !confirm('放弃当前页未保存的改动，读取最新版本？')) return
    clearTimeout(timer.current)
    pending.current = undefined
    saved.current = undefined
    latest.current = undefined
    fail('')
    await refresh()
  }
  useEffect(() => {
    void refresh()
    let id = 0
    const off = onCanvasInvalidate(() => {
      clearTimeout(id)
      id = window.setTimeout(() => void refresh(), 320)
    })
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current !== saved.current?.plan) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('beforeunload', warn)
    return () => {
      off()
      clearTimeout(id)
      clearTimeout(timer.current)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('beforeunload', warn)
    }
  }, [refresh])
  return { view, error, sync, edit, savePreviews, flush, refresh, reload, changed }
}
