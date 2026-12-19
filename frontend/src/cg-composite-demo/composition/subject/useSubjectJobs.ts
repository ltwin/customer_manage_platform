import { useEffect, useRef, useState } from 'react'
import type { Entry, ElementImage } from '../document.ts'
import type { Plan } from './contract.ts'
import { readNormal, startNormal, type Candidate } from './jobs.ts'
import { alignedNormal, rawPixels } from './normal.ts'
import { normalRequest, planSubjects, type NormalRequest, type SubjectReport } from './requests.ts'

export type MapTask = {
  image: ElementImage
  before?: HTMLCanvasElement
  request?: NormalRequest
  id?: string
  status: 'ready' | 'running' | 'candidate' | 'error' | 'paused'
  message: string
  candidate?: Candidate
}
type Analysis = {
  report: SubjectReport
  prompt: string
  plan?: Plan
  error?: string
}
const message = (e: unknown) =>
  e instanceof TypeError
    ? '连接中断，任务可能仍在运行。请先核对任务状态。'
    : e instanceof Error
      ? e.message
      : '未完成，请检查网络和素材'

export function currentMap(task: MapTask, entry: Entry) {
  return task.image.pixels === entry.image?.pixels && task.before === entry.subject?.map?.pixels
}

// Retain both previews and receipts across 3D/2D switches, but not across
// shots. Completion only adds a candidate. No async writer touches the scene.
export function useSubjectJobs() {
  const [tasks, setTasks] = useState<Record<string, MapTask>>({})
  const [agent, setAgent] = useState<Analysis>()
  const flights = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const pending = flights.current
    return () => {
      pending.forEach((c) => c.abort())
      pending.clear()
    }
  }, [])
  function prepare(id: string, entry: Entry) {
    if (!entry.image || tasks[id] || flights.current.has(id)) return
    const request = normalRequest(entry.image)
    const next: MapTask = {
      image: entry.image,
      before: entry.subject?.map?.pixels,
      request,
      status: 'ready',
      message: '',
    }
    setTasks((old) => ({ ...old, [id]: next }))
  }
  function clear(id: string) {
    if (flights.current.has(id)) return
    setTasks((old) => {
      const next = { ...old }
      delete next[id]
      return next
    })
  }
  async function execute(id: string, entry: Entry, file?: File) {
    if (!entry.image || flights.current.has(id)) return
    const task: MapTask | undefined = file
      ? { image: entry.image, before: entry.subject?.map?.pixels, status: 'running', message: '读取贴图' }
      : tasks[id]
    if (
      !task ||
      (!file && !task.request) ||
      (!file && !task.id && task.status !== 'ready') ||
      (!task.id && !currentMap(task, entry))
    )
      return
    const ctrl = new AbortController()
    flights.current.set(id, ctrl)
    let state = task
    function update(part: Partial<MapTask>) {
      if (ctrl.signal.aborted) return
      state = { ...state, ...part }
      const value = state
      setTasks((old) => ({ ...old, [id]: value }))
    }
    try {
      update({ status: 'running', message: file ? '读取贴图…' : task.id ? '恢复查询…' : '正在提交 1 张法线图…' })
      let candidate: Candidate
      if (file) {
        candidate = alignedNormal(task.image, await rawPixels(file), 'file', file.name)
      } else {
        const request = task.request!
        const ticket = task.id ?? (await startNormal(request, ctrl.signal))
        update({ id: ticket, message: '已提交，等待结果…' })
        candidate = await readNormal(task.image, request, ticket, update, ctrl.signal)
      }
      update({ candidate, status: 'candidate', message: '' })
    } catch (err) {
      update({ status: 'error', message: message(err) })
    } finally {
      if (flights.current.get(id) === ctrl) flights.current.delete(id)
    }
  }
  function pause(id: string) {
    const task = tasks[id]
    if (!task?.id) return
    flights.current.get(id)?.abort()
    flights.current.delete(id)
    setTasks((old) => ({
      ...old,
      [id]: { ...task, status: 'paused', message: '已暂停查询。云端任务可能仍在运行及计费。' },
    }))
  }
  async function analyze(report: SubjectReport, prompt: string) {
    if (flights.current.has('agent')) return
    const ctrl = new AbortController()
    flights.current.set('agent', ctrl)
    setAgent({ report, prompt })
    try {
      const plan = await planSubjects(report, prompt, ctrl.signal)
      if (!ctrl.signal.aborted) setAgent({ report, prompt, plan })
    } catch (err) {
      if (!ctrl.signal.aborted) setAgent({ report, prompt, error: message(err) })
    } finally {
      if (flights.current.get('agent') === ctrl) flights.current.delete('agent')
    }
  }
  function resetAgent() {
    flights.current.get('agent')?.abort()
    flights.current.delete('agent')
    setAgent(undefined)
  }
  return { tasks, prepare, execute, pause, clear, agent, analyze, resetAgent }
}
export type SubjectJobs = ReturnType<typeof useSubjectJobs>
