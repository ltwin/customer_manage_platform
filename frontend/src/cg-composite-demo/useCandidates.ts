import { useState, useRef, useEffect } from 'react'
import type { Take } from './vfxTypes.ts'
import { restoreCandidate, localLight, type CloudRequest } from './shotImages.ts'

export type Model = { id: string; label: string; supportsNativeMask: boolean }
export type Engine = 'cloud' | 'local' | 'sample'
export type Submission = { take: Take; request?: CloudRequest; count: number; engine: Engine }
type Nb3JobSnapshot = {
  jobId: string
  modelId: string
  modelLabel: string
  endpoint: string
  status: 'uploading' | 'running' | 'done' | 'failed'
  message: string
  probeNote: string
  candidates: {
    index: number
    status: 'queued' | 'running' | 'ready' | 'safety_rejected' | 'failed'
    imageUrl?: string
    durationMs?: number
    errorCode?: string
    errorMessage?: string
    billable?: boolean
  }[]
}

export function useCandidates(enabled: boolean) {
  const [models, setModels] = useState<Model[]>([])
  const [online, setOnline] = useState(false)
  const [status, setStatus] = useState('')
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState<{ take: Take; urls: string[] } | null>(null)
  const [running, setRunning] = useState(false)
  const task = useRef<{ id?: string; stop: boolean } | null>(null)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void fetch('/__cg-demo/nb3/status', { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error()
        const data = await r.json()
        if (!controller.signal.aborted) {
          setModels(data.models)
          setOnline(data.ready)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailure('无法连接本地生成服务')
      })
    return () => {
      controller.abort()
      task.current = null
    }
  }, [enabled])

  const stop = () => {
    const current = task.current
    if (!current) return
    current.stop = true
    if (current.id)
      void fetch('/__cg-demo/nb3/jobs/' + current.id + '/stop', { method: 'POST' }).catch(() =>
        setFailure('停止请求失败，请检查任务状态'),
      )
    setStatus('已请求停止排队，等待已提交的结果…')
  }

  async function run({ take, request, count, engine }: Submission) {
    if (task.current) return { error: '已有任务正在处理' }
    const token: { id?: string; stop: boolean } = { stop: false }
    task.current = token
    setRunning(true)
    setStatus('准备候选…')
    setResult(null)
    setFailure('')
    try {
      if (!request) {
        const urls =
          engine === 'sample'
            ? ['/cg-demo-assets/cand-1-street.jpg', '/cg-demo-assets/cand-2-beacon.jpg'].slice(0, count)
            : await Promise.all(Array.from({ length: count }, (_, i) => localLight(take.base, i)))
        setResult({ take, urls })
        return { ready: true }
      }
      setStatus('正在提交给 RunningHub…')
      const res = await fetch('/__cg-demo/nb3/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      const job = await res.json()
      if (!res.ok || !job.jobId) throw new Error(job.error || '未能提交任务')
      token.id = job.jobId
      if (token.stop) stop()
      const urls: string[] = []
      while (task.current === token) {
        const response = await fetch('/__cg-demo/nb3/jobs/' + token.id)
        if (!response.ok) throw new Error('查询中断，任务可能仍在运行，请勿重复提交')
        const snap: Nb3JobSnapshot = await response.json()
        if (task.current !== token) return
        setStatus(snap.message)
        for (const candidate of snap.candidates) {
          if (candidate.status === 'ready' && candidate.imageUrl && !urls[candidate.index]) {
            urls[candidate.index] = await restoreCandidate(candidate.imageUrl, take)
            setResult({ take, urls: urls.slice() })
          }
        }
        if (snap.status === 'failed')
          throw new Error(snap.candidates[0]?.errorMessage || snap.message || '生成失败')
        if (snap.status === 'done') {
          if (!urls.length) throw new Error('没有返回可用图片')
          const failed = snap.candidates.find((c) => c.errorMessage)
          if (failed) setFailure(failed.errorMessage || '部分候选未完成')
          return { ready: true }
        }
        await new Promise((resolve) => setTimeout(resolve, 1200))
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : '请求状态未知，请勿盲目重试'
      setFailure(error)
      return { error }
    } finally {
      if (task.current === token) {
        setRunning(false)
        task.current = null
      }
    }
  }
  return {
    models,
    online,
    status,
    failure,
    setFailure,
    running,
    result,
    run,
    stop,
    discard: () => setResult(null),
  }
}
