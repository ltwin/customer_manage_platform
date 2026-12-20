import { useEffect, useRef, useState } from 'react'
import type { Entry } from '../document.ts'
import type { Views } from './cloud.ts'
import { canResume, currentDraft, matchFile, recover, runPlan, type Draft, type Plan } from './requests.ts'

const problem = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError) ? e.message : '连接异常。远端提交可能已计费，请先核对任务。'
type Local = { file: File; returnPart?: number } | { sample: true }
type Work = { plan: Plan } | { resume: true } | { taskId: string } | Local
function fresh(entry: Entry): Draft {
  if (!entry.image) throw Error('请选择图像主体')
  return { image: entry.image, views: {}, status: 'idle', message: '' }
}

// Lives on the shot, not the inspector. A late completion can only create
// a candidate for its originating ID, never write into the active selection.
export function useProxyJobs() {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const live = useRef(drafts)
  const flights = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const pending = flights.current
    return () => {
      pending.forEach((c) => c.abort())
      pending.clear()
    }
  }, [])
  function put(id: string, value?: Draft) {
    const next = { ...live.current }
    if (value) next[id] = value
    else delete next[id]
    live.current = next
    setDrafts(next)
  }
  function read(id: string, entry: Entry) {
    if (flights.current.has(id)) throw Error('当前主体仍有任务在执行')
    const draft = live.current[id] ?? fresh(entry)
    if (!currentDraft(draft, entry)) throw Error('素材或代理已更换，请先保留旧结果并清除任务')
    return draft
  }
  function clear(id: string, all = false) {
    if (flights.current.has(id)) return
    const d = live.current[id]
    put(
      id,
      !all && d && Object.keys(d.views).length
        ? { image: d.image, views: d.views, previousViews: d.previousViews, status: 'idle', message: '' }
        : undefined,
    )
  }
  function setViews(id: string, entry: Entry, views: Views) {
    const d = read(id, entry)
    if (d.status !== 'idle') throw Error('请先处理已有任务')
    put(id, { ...d, views, message: '' })
  }
  function swapViews(id: string, entry: Entry) {
    const d = read(id, entry)
    if (d.status !== 'idle' || !d.previousViews) throw Error('没有可切换的视图版本')
    put(id, { ...d, views: d.previousViews, previousViews: d.views, message: '' })
  }
  const [presets] = useState(() => new Map<string, import('./cloud.ts').Detail>())
  function prepare(id: string, entry: Entry, plan: Plan) {
    const d = read(id, entry)
    if (d.status !== 'idle') throw Error('请先处理已有任务')
    put(id, { ...d, before: entry.subject?.rig, plan, receipt: undefined, status: 'confirm', message: '' })
  }
  function stop(id: string) {
    const d = live.current[id]
    if (d?.status !== 'running' || !d.file) return
    flights.current.get(id)?.abort()
    flights.current.delete(id)
    put(id, { ...d, status: 'error', message: '已停止本机匹配，原始 GLB 仍可下载。' })
  }
  function pause(id: string) {
    const d = live.current[id]
    if (!d?.receipt || d.status !== 'running') return
    flights.current.get(id)?.abort()
    flights.current.delete(id)
    put(id, { ...d, status: 'paused', message: '暂停查询中，云端可能仍在运行及计费。' })
  }
  async function execute(id: string, entry: Entry, work: Work) {
    const existing = live.current[id]
    if (flights.current.has(id)) throw Error('任务已在执行')
    const continuing = 'resume' in work
    const d = continuing ? existing : read(id, entry)
    if (
      !d ||
      (continuing
        ? !d.receipt || d.status !== 'paused'
        : d.status !== 'idle' && !(d.status === 'confirm' && 'plan' in work && d.plan === work.plan))
    )
      throw Error('请先处理现有任务，不要重复提交')
    let plan = continuing ? d.plan : 'plan' in work ? work.plan : undefined
    const ctrl = new AbortController()
    flights.current.set(id, ctrl)
    let state: Draft = {
      ...d,
      returnPart: 'file' in work ? work.returnPart : undefined,
      plan,
      before: continuing ? d.before : entry.subject?.rig,
      receipt: continuing ? d.receipt : undefined,
      status: 'running',
      started: continuing ? d.started : Date.now(),
      message: continuing || 'taskId' in work ? '恢复查询…' : plan ? '准备发送…' : '读取模型…',
    }
    function update(change: Partial<Draft>) {
      if (ctrl.signal.aborted) return
      state = { ...state, ...change }
      put(id, state)
    }
    put(id, state)
    try {
      let file: Blob
      if ('taskId' in work) {
        const restored = await recover(work.taskId, ctrl.signal)
        ctrl.signal.throwIfAborted()
        plan = restored.plan
        update(restored)
      }
      if (plan) {
        const result = await runPlan(
          plan,
          state.receipt,
          (receipt) => update({ receipt, message: receipt.message }),
          ctrl.signal,
        )
        if ('views' in result) {
          update({
            views: result.views,
            previousViews: Object.values(d.views).some(Boolean) ? d.views : undefined,
            status: 'idle',
            plan: undefined,
            message: '请核对方向、姿态和配件，点任意图可替换。',
          })
          return state
        }
        file = result.file
      } else if ('file' in work) file = work.file
      else {
        const reply = await fetch('/cg-demo-assets/subject-bottle.glb', { signal: ctrl.signal })
        if (!reply.ok) throw Error('未找到本机样片')
        file = await reply.blob()
      }
      ctrl.signal.throwIfAborted()
      update({ file, message: '匹配原片轮廓…' })
      const name =
        'file' in work
          ? work.file.name
          : 'sample' in work
            ? 'LUNE · Tripo 实测'
            : 'Tripo · ' + (plan?.step === 'single' ? '单图' : '多视图')
      const candidate = await matchFile(
        file,
        name,
        d.image,
        'file' in work ? 'file' : 'sample' in work ? 'sample' : 'tripo',
        ctrl.signal,
        state.returnPart !== undefined,
        entry.subject?.normal === 'map' ? entry.subject.map : undefined,
      )
      ctrl.signal.throwIfAborted()
      if (state.receipt?.taskId)
        candidate.asset.provenance = { taskId: state.receipt.taskId, credits: state.receipt.credits }
      update({ candidate, status: 'candidate', message: '' })
      return state
    } catch (e) {
      update({
        status: state.receipt && !state.file && canResume(e) ? 'paused' : 'error',
        message: problem(e),
      })
    } finally {
      if (flights.current.get(id) === ctrl) flights.current.delete(id)
    }
  }
  return { presets, drafts, read, clear, prepare, setViews, swapViews, pause, stop, execute }
}
