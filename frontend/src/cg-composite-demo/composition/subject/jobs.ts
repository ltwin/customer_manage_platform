import type { ElementImage } from '../document.ts'
import { normalCandidate, type NormalRequest } from './requests.ts'

export type Candidate = Awaited<ReturnType<typeof normalCandidate>>
export type JobStage = { message: string; jobId?: string }

export async function startNormal(req: NormalRequest, signal: AbortSignal) {
  const r = await fetch('/__cg-demo/nb3/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req.input, confirm: true }),
    signal,
  })
  const body = await r.json()
  if (!r.ok || typeof body.jobId !== 'string' || !body.jobId)
    throw Error(typeof body.error === 'string' ? body.error : '未能提交法线请求')
  return body.jobId as string
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1250)
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function readNormal(
  image: ElementImage,
  req: NormalRequest,
  jobId: string,
  onStage: (progress: JobStage) => void,
  signal: AbortSignal,
): Promise<Candidate> {
  const path = '/__cg-demo/nb3/jobs/' + encodeURIComponent(jobId)
  while (!signal.aborted) {
    const r = await fetch(path, { signal, cache: 'no-store' })
    if (!r.ok) throw Error(r.status === 404 ? '任务已过期或开发服务已重启' : '查询中断，请恢复查询，避免重复提交')
    const job = await r.json()
    const result = job.candidates?.[0]
    if (
      result?.status === 'ready' &&
      typeof result.imageUrl === 'string' &&
      /^\/__cg-demo\/nb3\/image\/[a-z0-9-]+$/i.test(result.imageUrl)
    ) {
      const imageResponse = await fetch(result.imageUrl, { signal, redirect: 'error' })
      if (!imageResponse.ok) throw Error('无法下载法线结果，请恢复查询')
      return normalCandidate(image, req, await imageResponse.blob())
    }
    if (job.status === 'failed' || job.status === 'done')
      throw Error(result?.errorMessage || job.message || '没有返回法线')
    onStage({ jobId, message: job.message || '正在生成法线…' })
    await pause(signal)
  }
  throw signal.reason
}
