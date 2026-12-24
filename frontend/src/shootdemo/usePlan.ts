import { useCallback, useEffect, useRef, useState } from 'react'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { readPlan, writePlan, type Doc, type Plan } from './data.ts'

export function usePlan(id: string) {
  const saved = useRef<Doc | undefined>(undefined)
  const latest = useRef<Plan | undefined>(undefined)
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
          const plan = latest.current
          if (plan.shots.some((s) => !s.name.trim())) throw Error('请填写镜头名再保存')
          status('正在保存…')
          const receipt = await writePlan(saved.current, plan)
          const d = await readPlan(id)
          if (d.revision !== receipt.revision && latest.current !== plan) {
            throw Error('保存时有其他人修改了策划，请核对后再继续')
          }
          saved.current = d
          if (latest.current === plan) latest.current = d.plan
          show({ ...d, plan: latest.current })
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
  function edit(next: Plan) {
    latest.current = next
    show({ ...saved.current!, plan: next })
    status('编辑中')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 520)
  }
  async function reload() {
    if (flight.current) await flight.current
    if (latest.current !== saved.current?.plan && !confirm('放弃当前页未保存的改动，读取最新版本？')) return
    clearTimeout(timer.current)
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
  return { view, error, sync, edit, flush, refresh, reload, changed }
}
